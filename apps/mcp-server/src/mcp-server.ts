/**
 * RADARMatrix MCP Server — Production MCP Protocol Implementation
 *
 * Implements the Model Context Protocol over Streamable HTTP.
 * Supports: initialize, tools/list, tools/call, notifications.
 *
 * Security: Integrates with the existing RADARMatrix gateway
 * for authentication, authorization, workspace isolation, and audit.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { TOOL_REGISTRY } from "./chatgpt-app-contract.ts";
import { handleRequest as gatewayHandleRequest } from "./mcp-gateway.ts";

// ---------------------------------------------------------------------------
// MCP Protocol Constants
// ---------------------------------------------------------------------------

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "radarmatrix", version: "0.9.0" };

// ---------------------------------------------------------------------------
// JSON-RPC Types
// ---------------------------------------------------------------------------

interface JSONRPCRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JSONRPCResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// ---------------------------------------------------------------------------
// Tool Conversion
// ---------------------------------------------------------------------------

function listTools() {
  return Object.values(TOOL_REGISTRY).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: {
      type: "object",
      properties: tool.input_schema.properties || {},
      required: tool.input_schema.required || [],
    },
  }));
}

// ---------------------------------------------------------------------------
// Context Extraction
// ---------------------------------------------------------------------------

interface RequestContext {
  caller_id: string;
  workspace_id: string;
  roles: string[];
  token?: string;
}

function extractContext(req: IncomingMessage): RequestContext | null {
  const mode = process.env.RADARMATRIX_RUNTIME_MODE;

  // Development/test identities are explicit fixtures and are never accepted
  // in production. Production identity is re-derived and verified by the
  // gateway's Ed25519 token provider; no role is accepted from the client.
  if (mode === "development" || mode === "test") {
    return {
      caller_id: (req.headers["x-caller-id"] as string) || "dev-admin",
      workspace_id: (req.headers["x-workspace-id"] as string) || "w_dev",
      roles: ["admin"],
    };
  }

  if (mode !== "production") return null;

  const authorization = req.headers.authorization;
  const match = typeof authorization === "string"
    ? /^Bearer\\s+(\\S+)$/i.exec(authorization)
    : null;
  const workspaceId = req.headers["x-workspace-id"];
  if (!match || typeof workspaceId !== "string" || !workspaceId.trim()) return null;

  // The JWT payload is decoded only to populate the gateway's required
  // caller_id field. It is NOT trusted here: gatewayHandleRequest verifies
  // the Ed25519 signature, issuer, audience, expiry, token purpose, and
  // subject equality before accepting the request.
  let callerId = "";
  try {
    const segments = match[1].split(".");
    if (segments.length !== 3) return null;
    const claims = JSON.parse(Buffer.from(segments[1], "base64url").toString("utf8"));
    if (typeof claims.sub !== "string" || !claims.sub.trim()) return null;
    callerId = claims.sub;
  } catch {
    return null;
  }

  return {
    caller_id: callerId,
    workspace_id: workspaceId,
    roles: [],
    token: match[1],
  };
}

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------

async function callTool(
  name: string,
  args: Record<string, unknown>,
  ctx: RequestContext,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const gatewayRequest = {
    tool: name,
    params: args,
    context: {
      caller_id: ctx.caller_id,
      workspace_id: ctx.workspace_id,
      request_id: `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      token: ctx.token,
    },
  };

  const response = gatewayHandleRequest(gatewayRequest);

  if (response.success && response.data) {
    return {
      content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
    };
  }

  const err = response.error;
  return {
    content: [
      {
        type: "text",
        text: err ? `${err.code}: ${err.message}` : "Unknown error",
      },
    ],
    isError: true,
  };
}

// ---------------------------------------------------------------------------
// MCP Method Handlers
// ---------------------------------------------------------------------------

async function handleInitialize(): Promise<unknown> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: SERVER_INFO,
  };
}

async function handleToolsList(): Promise<unknown> {
  return { tools: listTools() };
}

async function handleToolsCall(
  params: Record<string, unknown>,
  ctx: RequestContext,
): Promise<unknown> {
  const name = params.name as string;
  const args = (params.arguments as Record<string, unknown>) || {};

  if (!name || !TOOL_REGISTRY[name]) {
    return {
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
      isError: true,
    };
  }

  return callTool(name, args, ctx);
}

// ---------------------------------------------------------------------------
// Main Request Handler
// ---------------------------------------------------------------------------

function sendJSONRPC(
  res: ServerResponse,
  id: string | number | null,
  result?: unknown,
  error?: { code: number; message: string },
): void {
  const response: JSONRPCResponse = { jsonrpc: "2.0", id };
  if (error) {
    response.error = error;
  } else {
    response.result = result;
  }

  res.writeHead(200, {
    "Content-Type": "application/json",
    "Cache-Control": "no-cache",
  });
  res.end(JSON.stringify(response));
}

function sendError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code, message },
    }),
  );
}

/**
 * Handle an MCP request at /mcp.
 * Supports POST (JSON-RPC) and GET (health/info).
 */
export async function handleMCPRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  // CORS is opt-in and origin-allowlisted. Non-browser MCP clients do not
  // need CORS; browser clients must be explicitly configured by the owner.
  const origin = req.headers.origin;
  const allowedOrigins = new Set(
    (process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const originAllowed = typeof origin === "string" && allowedOrigins.has(origin);
  if (originAllowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Workspace-ID",
    );
  }

  if (req.method === "OPTIONS") {
    if (typeof origin === "string" && !originAllowed) {
      res.writeHead(403);
      res.end();
      return;
    }
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET") {
    // MCP info endpoint
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        name: SERVER_INFO.name,
        version: SERVER_INFO.version,
        protocolVersion: PROTOCOL_VERSION,
        transport: "streamable-http",
        capabilities: ["tools"],
      }),
    );
    return;
  }

  if (req.method !== "POST") {
    sendError(res, 405, -32600, "Method not allowed");
    return;
  }

  // Extract authentication context
  const ctx = extractContext(req);
  if (!ctx) {
    sendError(res, 401, -32001, "Unauthorized: authentication required");
    return;
  }

  // Read and parse body
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) {
      sendError(res, 413, -32600, "Request too large");
      return;
    }
  }

  let message: JSONRPCRequest;
  try {
    message = JSON.parse(body);
  } catch {
    sendError(res, 400, -32700, "Parse error: invalid JSON");
    return;
  }

  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    sendError(res, 400, -32600, "Invalid Request");
    return;
  }

  const id = message.id ?? null;

  try {
    switch (message.method) {
      case "initialize":
        sendJSONRPC(res, id, await handleInitialize());
        break;

      case "tools/list":
        sendJSONRPC(res, id, await handleToolsList());
        break;

      case "tools/call":
        sendJSONRPC(res, id, await handleToolsCall(message.params || {}, ctx));
        break;

      case "notifications/initialized":
        // Notification — no response needed
        res.writeHead(202);
        res.end();
        break;

      case "ping":
        sendJSONRPC(res, id, {});
        break;

      default:
        sendJSONRPC(res, id, undefined, {
          code: -32601,
          message: `Method not found: ${message.method}`,
        });
    }
  } catch (error) {
    sendJSONRPC(res, id, undefined, {
      code: -32603,
      message: error instanceof Error ? error.message : "Internal error",
    });
  }
}

/**
 * MCP health check endpoint at /mcp/health.
 */
export function handleMCPHealth(res: ServerResponse): void {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      success: true,
      data: {
        status: "ok",
        service: "radarmatrix-mcp",
        version: SERVER_INFO.version,
        protocolVersion: PROTOCOL_VERSION,
        runtimeMode: process.env.RADARMATRIX_RUNTIME_MODE || "fail_closed",
      },
    }),
  );
}
