import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateEd25519KeyPair } from "../apps/mcp-server/src/auth/token-service.ts";

process.env.RADARMATRIX_RUNTIME_MODE = "test";
process.env.RADARMATRIX_WORKSPACE_ID = "w_dev";

const { handleMCPRequest, handleMCPHealth, handleProtectedResourceMetadata, handleAuthorizationServerMetadata } = await import("../apps/mcp-server/src/mcp-server.ts");
const { authorize } = await import("../apps/mcp-server/src/mcp-gateway.ts");

let server;
let baseUrl;
let oauthDirectory;

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/mcp") return handleMCPRequest(req, res);
    if (url.pathname === "/mcp/health") return handleMCPHealth(res);
    if (url.pathname === "/.well-known/oauth-protected-resource") return handleProtectedResourceMetadata(req, res);
    if (url.pathname === "/.well-known/oauth-authorization-server") return handleAuthorizationServerMetadata(req, res);
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  oauthDirectory = mkdtempSync(join(tmpdir(), "radarmatrix-mcp-oauth-"));
  const keys = generateEd25519KeyPair();
  const membershipFile = join(oauthDirectory, "membership.json");
  writeFileSync(membershipFile, JSON.stringify({
    admin_123: [{ workspace: "w_dev", role: "admin" }],
  }));
  const projectRoot = join(oauthDirectory, "project");
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(join(projectRoot, "README.md"), "MCP repository tool evidence\n");
  process.env.RADARMATRIX_WORKSPACE_ROOTS = JSON.stringify({ project_test: projectRoot });
  process.env.RADARMATRIX_WORKSPACE_PROJECTS = JSON.stringify({ w_dev: ["project_test"] });
  process.env.RADARMATRIX_OAUTH_ISSUER = `${baseUrl}/oauth`;
  process.env.RADARMATRIX_MCP_RESOURCE_URL = `${baseUrl}/mcp`;
  process.env.RADARMATRIX_AUDIENCE = "radarmatrix-test";
  process.env.RADARMATRIX_AUTH_PRIVATE_KEY = keys.privateKeyPem;
  process.env.RADARMATRIX_AUTH_PUBLIC_KEY = keys.publicKeyPem;
  process.env.RADARMATRIX_MEMBERSHIP_FILE = membershipFile;
  process.env.RADARMATRIX_OAUTH_STORE_FILE = join(oauthDirectory, "oauth-store.json");
  process.env.RADARMATRIX_OAUTH_CLIENTS = JSON.stringify([{
    client_id: "test-client",
    client_name: "Test Client",
    redirect_uris: ["http://127.0.0.1/callback"],
    agent_id: "admin_123",
    workspace_id: "w_dev",
    scopes: ["radar.read", "radar.write"],
  }]);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (oauthDirectory) rmSync(oauthDirectory, { recursive: true, force: true });
  delete process.env.RADARMATRIX_WORKSPACE_ROOTS;
  delete process.env.RADARMATRIX_WORKSPACE_PROJECTS;
});

async function makeClient() {
  const client = new Client({ name: "radarmatrix-test-client", version: "1.0.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { "x-caller-id": "admin_123", "x-workspace-id": "w_dev" } },
  });
  await client.connect(transport);
  return { client, transport };
}

test("official MCP client initializes, discovers tools, and calls a tool", async () => {
  const { client, transport } = await makeClient();
  try {
    assert.ok(transport.sessionId, "server should issue an MCP session ID");
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    assert.ok(names.includes("radar.search"));
    assert.ok(names.includes("radar.search_code"));
    assert.ok(names.includes("radar.read_file"));
    assert.ok(names.includes("radar.list_agents"));
    const result = await client.callTool({ name: "radar.list_agents", arguments: { workspace_id: "w_dev", category: "auto" } });
    assert.ok(Array.isArray(result.content));
    assert.notEqual(result.isError, true);
    const readFileTool = tools.tools.find((tool) => tool.name === "radar.read_file");
    assert.equal(readFileTool.inputSchema.additionalProperties, false);
    const projects = await client.callTool({ name: "radar.list_projects", arguments: { workspace_id: "w_dev" } });
    assert.notEqual(projects.isError, true);
    assert.deepEqual(JSON.parse(projects.content[0].text).projects, [{ id: "project_test", name: "project_test" }]);
    const file = await client.callTool({ name: "radar.read_file", arguments: { workspace_id: "w_dev", project_id: "project_test", path: "README.md" } });
    assert.notEqual(file.isError, true);
    assert.match(JSON.parse(file.content[0].text).content, /MCP repository tool evidence/);
  } finally {
    await client.close();
    await transport.close();
  }
});

test("unauthenticated production requests receive a Bearer challenge", async () => {
  const previousMode = process.env.RADARMATRIX_RUNTIME_MODE;
  process.env.RADARMATRIX_RUNTIME_MODE = "production";
  try {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") || "", /Bearer/);
    assert.match(response.headers.get("www-authenticate") || "", /oauth-protected-resource/);
  } finally {
    process.env.RADARMATRIX_RUNTIME_MODE = previousMode;
  }
});

test("protected resource and authorization server metadata are discoverable", async () => {
  const resourceResponse = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
  assert.equal(resourceResponse.status, 200);
  const resource = await resourceResponse.json();
  assert.equal(resource.resource, `${baseUrl}/mcp`);
  assert.deepEqual(resource.authorization_servers, [`${baseUrl}/oauth`]);

  const authorizationResponse = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
  assert.equal(authorizationResponse.status, 200);
  const authorization = await authorizationResponse.json();
  assert.ok(authorization.issuer);
  assert.equal(authorization.issuer, `${baseUrl}/oauth`);
  assert.equal(authorization.token_endpoint, `${baseUrl}/oauth/token`);
  assert.deepEqual(authorization.code_challenge_methods_supported, ["S256"]);
});

test("OAuth scopes are enforced in addition to workspace roles", () => {
  const principal = {
    caller_id: "admin_123",
    caller_roles: ["admin"],
    workspace_id: "w_dev",
    tool: "radar.remember",
    params: { workspace_id: "w_dev" },
  };
  assert.equal(authorize({ ...principal, caller_scopes: ["radar.read"] }), false);
  assert.equal(authorize({ ...principal, caller_scopes: ["radar.write"] }), true);
  assert.equal(authorize({ ...principal, tool: "radar.search", caller_scopes: ["radar.read"] }), true);
  assert.equal(authorize({ ...principal, tool: "radar.search", caller_scopes: ["radar.write"] }), false);
});

test("MCP rejects browser origins that are not explicitly allowlisted", async () => {
  const previous = process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
  process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = "https://trusted.example";
  try {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { origin: "https://attacker.example" },
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  } finally {
    if (previous === undefined) delete process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
    else process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = previous;
  }
});

test("MCP grants browser CORS only to an explicitly allowlisted origin", async () => {
  const previous = process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
  process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = "https://trusted.example";
  try {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { origin: "https://trusted.example" },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://trusted.example");
  } finally {
    if (previous === undefined) delete process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
    else process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = previous;
  }
});

test("MCP health reports the actual runtime mode", async () => {
  const response = await fetch(`${baseUrl}/mcp/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.data.service, "radarmatrix-mcp");
  assert.equal(body.data.runtimeMode, "test");
});
