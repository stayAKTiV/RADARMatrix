import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

import { TOOL_REGISTRY } from "./chatgpt-app-contract.ts";
import {
  authenticate as gatewayAuthenticate,
  handleRequest as gatewayHandleRequest,
  handleDurableWriteRequest as gatewayHandleDurableWriteRequest,
  isWriteOperation,
  validateWorkspaceIsolation,
} from "./mcp-gateway.ts";
import { RemoteD1ExecutionClient } from "./runtime/durable-execution/remote-client.ts";
import { oauthConfigFromEnv } from "./auth/oauth-server.ts";
import { createRateLimiter } from "./auth/rate-limit.ts";
import { protocolVersionError } from "./auth/protocol-negotiation.ts";

const SERVER_INFO = { name: "radarmatrix", version: "0.9.0" };
const MAX_SESSIONS = 128;
const SESSION_TTL_MS = 30 * 60 * 1000;

interface Session {
  server: Server;
  transport: StreamableHTTPServerTransport;
  identity: RequestIdentity;
  lastActive: number;
}

interface RequestIdentity {
  caller_id: string;
  workspace_id: string;
  roles: string[];
  scopes: string[];
  token: string;
}

const sessions = new Map<string, Session>();
const mcpRateLimiter = createRateLimiter({ maxRequests: 120, windowMs: 60_000 });
const durableExecutionClient = new RemoteD1ExecutionClient(process.env);

function requestRateLimitKey(req: IncomingMessage): string {
  const forwarded = process.env.RADARMATRIX_TRUST_PROXY === "true"
    ? req.headers["x-forwarded-for"]
    : undefined;
  const address = typeof forwarded === "string"
    ? forwarded.split(",", 1)[0].trim()
    : req.socket.remoteAddress;
  return address || "unknown";
}

function runtimeMode(): string {
  return process.env.RADARMATRIX_RUNTIME_MODE || "fail_closed";
}

function publicBaseUrl(req: IncomingMessage): string {
  const configured = process.env.RADARMATRIX_PUBLIC_URL;
  if (configured) return configured.replace(/\/$/, "");
  const host = req.headers.host;
  if (!host || !/^[a-z0-9.:-]+$/i.test(host)) return "http://localhost";
  const protocol = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  return `${protocol}://${host}`;
}

function applyMcpCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  const configured = process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS
    ?? process.env.RADARMATRIX_ALLOWED_ORIGINS
    ?? "https://matrix.remradar.com,https://matrix.radarcharts.net";
  const allowedOrigins = new Set(
    configured.split(",").map((value) => value.trim()).filter(Boolean),
  );
  const originAllowed = typeof origin === "string" && allowedOrigins.has(origin);
  if (typeof origin === "string" && originAllowed) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type, authorization, mcp-session-id, mcp-protocol-version, x-workspace-id, x-caller-id");
    res.setHeader("access-control-expose-headers", "mcp-session-id, www-authenticate");
  }
  return !(typeof origin === "string" && origin.length > 0 && !originAllowed);
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function sendRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: "2.0", id: null, error: { code, message } }, headers);
}

function workspaceFromRequest(req: IncomingMessage): string {
  const header = req.headers["x-workspace-id"];
  if (typeof header === "string" && header.trim()) return header.trim();
  if (process.env.RADARMATRIX_WORKSPACE_ID) return process.env.RADARMATRIX_WORKSPACE_ID;
  return runtimeMode() === "production" ? "" : "w_dev";
}

function bearerToken(req: IncomingMessage): string {
  const authorization = req.headers.authorization;
  const match = typeof authorization === "string" ? /^Bearer\s+(\S+)$/i.exec(authorization) : null;
  return match?.[1] || "";
}

function authenticateRequest(req: IncomingMessage): RequestIdentity | null {
  const mode = runtimeMode();
  const workspaceId = workspaceFromRequest(req);
  const token = bearerToken(req);
  const callerHeader = req.headers["x-caller-id"];
  const callerId = mode === "development" || mode === "test"
    ? (typeof callerHeader === "string" && callerHeader.trim() ? callerHeader.trim() : "admin_123")
    : "";

  const authenticated = gatewayAuthenticate({
    tool: "radar.get_context",
    params: { workspace_id: workspaceId },
    context: {
      caller_id: callerId,
      workspace_id: workspaceId,
      token,
      request_id: randomUUID(),
      timestamp: new Date().toISOString(),
    },
  });
  if (!authenticated) return null;

  const isolationRequest = {
    ...authenticated,
    caller_roles: authenticated.caller_roles,
  };
  if (!validateWorkspaceIsolation(isolationRequest)) return null;

  return {
    caller_id: authenticated.caller_id,
    workspace_id: authenticated.workspace_id,
    roles: authenticated.caller_roles,
    scopes: authenticated.caller_scopes || [],
    token,
  };
}

function authInfo(identity: RequestIdentity): AuthInfo {
  return {
    token: identity.token || "development-fixture",
    clientId: identity.caller_id,
    scopes: identity.scopes,
    extra: { workspace_id: identity.workspace_id },
  };
}

function listTools() {
  return Object.values(TOOL_REGISTRY).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: {
      type: "object" as const,
      properties: tool.input_schema.properties || {},
      required: tool.input_schema.required || [],
    },
  }));
}

function createServer(identity: RequestIdentity): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments || {};
    if (!TOOL_REGISTRY[name]) {
      return {
        content: [{ type: "text" as const, text: `Unknown tool: ${name}` }],
        isError: true,
      };
    }
    const gatewayRequest = {
      tool: name,
      params: args,
      context: {
        caller_id: identity.caller_id,
        workspace_id: identity.workspace_id,
        request_id: randomUUID(),
        timestamp: new Date().toISOString(),
        token: identity.token,
      },
    };
    // Production writes fail closed unless the separately hosted D1 Worker
    // has been explicitly enabled and its server-to-server credentials exist.
    const durableWriteMode = runtimeMode() === "production" ||
      process.env.RADARMATRIX_DURABLE_EXECUTION_ENABLED === "true";
    const response = isWriteOperation(name) && durableWriteMode
      ? await gatewayHandleDurableWriteRequest(gatewayRequest, durableExecutionClient)
      : gatewayHandleRequest(gatewayRequest);
    if (response.success && response.data) {
      return { content: [{ type: "text" as const, text: JSON.stringify(response.data, null, 2) }] };
    }
    const error = response.error;
    return {
      content: [{ type: "text" as const, text: error ? `${error.code}: ${error.message}` : "Tool execution failed" }],
      isError: true,
    };
  });
  return server;
}

function pruneSessions(now = Date.now()): void {
  for (const [id, session] of sessions) {
    if (now - session.lastActive > SESSION_TTL_MS) {
      sessions.delete(id);
      void session.transport.close().catch(() => undefined);
      void session.server.close().catch(() => undefined);
    }
  }
}

function isInitializeBody(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const message = body as { method?: unknown };
  return message.method === "initialize";
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1_048_576) throw new Error("PAYLOAD_TOO_LARGE");
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function handleMCPRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!applyMcpCors(req, res)) {
    res.writeHead(403);
    res.end();
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const rateLimit = mcpRateLimiter.consume(requestRateLimitKey(req));
  if (!rateLimit.allowed) {
    sendRpcError(res, 429, -32000, "Rate limit exceeded", { "retry-after": String(rateLimit.retryAfterSeconds) });
    return;
  }

  const identity = authenticateRequest(req);
  if (!identity) {
    sendRpcError(res, 401, -32001, "Unauthorized: a valid access token and workspace membership are required", {
      "www-authenticate": `Bearer resource_metadata="${publicBaseUrl(req)}/.well-known/oauth-protected-resource"`,
    });
    return;
  }
  if (req.method !== "POST" && req.method !== "DELETE" && req.method !== "GET") {
    sendRpcError(res, 405, -32600, "Method not allowed", { allow: "GET, POST, DELETE" });
    return;
  }

  pruneSessions();
  const sessionIdHeader = req.headers["mcp-session-id"];
  const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader : "";
  let body: unknown;
  if (req.method === "POST") {
    try {
      body = await readBody(req);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "PAYLOAD_TOO_LARGE";
      sendRpcError(res, tooLarge ? 413 : 400, tooLarge ? -32600 : -32700, tooLarge ? "Request body is too large" : "Invalid JSON");
      return;
    }
  }

  const protocolError = protocolVersionError(body);
  if (protocolError) {
    sendRpcError(res, 400, -32602, protocolError);
    return;
  }

  try {
    if (req.method === "DELETE") {
      const session = sessionId ? sessions.get(sessionId) : undefined;
      if (!session) {
        sendRpcError(res, 404, -32001, "Session not found");
        return;
      }
      if (session.identity.caller_id !== identity.caller_id || session.identity.workspace_id !== identity.workspace_id) {
        sendRpcError(res, 403, -32003, "Forbidden: session identity mismatch");
        return;
      }
      sessions.delete(sessionId);
      await session.transport.close();
      await session.server.close();
      res.writeHead(200);
      res.end();
      return;
    }

    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (session && (session.identity.caller_id !== identity.caller_id || session.identity.workspace_id !== identity.workspace_id)) {
      sendRpcError(res, 403, -32003, "Forbidden: session identity mismatch");
      return;
    }
    if (session) session.lastActive = Date.now();
    if (!session && !sessionId && isInitializeBody(body)) {
      if (sessions.size >= MAX_SESSIONS) {
        sendRpcError(res, 503, -32000, "Too many active MCP sessions");
        return;
      }
      const server = createServer(identity);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        maxRequestBodySize: 1_048_576,
        onsessioninitialized: (id) => {
          sessions.set(id, { server, transport, identity, lastActive: Date.now() });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      await server.connect(transport);
      (req as IncomingMessage & { auth?: AuthInfo }).auth = authInfo(identity);
      await transport.handleRequest(req, res, body);
      res.on("close", () => {
        if (!transport.sessionId) {
          void transport.close().catch(() => undefined);
          void server.close().catch(() => undefined);
        }
      });
      return;
    }
    if (!session) {
      sendRpcError(res, sessionId ? 404 : 400, -32001, sessionId ? "Session not found" : "A valid MCP session is required");
      return;
    }
    (req as IncomingMessage & { auth?: AuthInfo }).auth = authInfo(identity);
    await session.transport.handleRequest(req, res, body);
  } catch (error) {
    if (!res.headersSent) {
      sendRpcError(res, 500, -32603, "Internal server error");
    } else {
      res.end();
    }
  }
}

export function handleMCPHealth(res: ServerResponse): void {
  sendJson(res, 200, {
    success: true,
    data: {
      status: "ok",
      service: "radarmatrix-mcp",
      version: SERVER_INFO.version,
      transport: "streamable-http",
      runtimeMode: runtimeMode(),
      activeSessions: sessions.size,
    },
  });
}

export function handleProtectedResourceMetadata(_req: IncomingMessage, res: ServerResponse): void {
  const config = oauthConfigFromEnv(process.env);
  if (!config) {
    sendJson(res, 503, { error: "authorization_server_not_configured" });
    return;
  }
  sendJson(res, 200, {
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: [...new Set(config.clients.flatMap((client) => client.scopes))],
    bearer_methods_supported: ["header"],
    resource_name: "RADARMatrix MCP",
  });
}

export function handleAuthorizationServerMetadata(_req: IncomingMessage, res: ServerResponse): void {
  const config = oauthConfigFromEnv(process.env);
  if (!config) {
    sendJson(res, 503, { error: "authorization_server_not_configured" });
    return;
  }
  sendJson(res, 200, {
    issuer: config.issuer,
    authorization_endpoint: `${config.issuer}/authorize`,
    token_endpoint: `${config.issuer}/token`,
    revocation_endpoint: `${config.issuer}/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...new Set(config.clients.flatMap((client) => client.scopes))],
  });
}
