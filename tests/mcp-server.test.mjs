/**
 * Tests for the RADARMatrix MCP Server (mcp-server.ts)
 *
 * Tests the MCP protocol implementation:
 * - initialize handshake
 * - tools/list discovery
 * - tools/call execution
 * - Authentication challenges
 * - Error handling
 */

import { test } from "node:test";
import assert from "node:assert";

// Set test mode before importing
process.env.RADARMATRIX_RUNTIME_MODE = "test";

// Mock HTTP request
function createMockReq(method, headers = {}, body = "") {
  const chunks = [];
  if (body) chunks.push(Buffer.from(body));

  return {
    method,
    headers,
    [Symbol.asyncIterator]: async function* () {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function createMockRes() {
  return {
    _statusCode: 0,
    _headers: {},
    _body: "",
    setHeader(name, value) {
      this._headers[name] = value;
    },
    writeHead(status, headers) {
      this._statusCode = status;
      if (headers) Object.assign(this._headers, headers);
    },
    end(data) {
      if (data) this._body = data;
    },
  };
}

test("MCP GET /mcp returns server info", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq("GET");
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.name, "radarmatrix");
  assert.strictEqual(body.protocolVersion, "2024-11-05");
  assert.strictEqual(body.transport, "streamable-http");
});

test("MCP initialize handshake", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq(
    "POST",
    {
      "x-caller-id": "test-user",
      "x-workspace-id": "w_test",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    }),
  );
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.jsonrpc, "2.0");
  assert.strictEqual(body.id, 1);
  assert.ok(body.result);
  assert.strictEqual(body.result.protocolVersion, "2024-11-05");
  assert.strictEqual(body.result.serverInfo.name, "radarmatrix");
});

test("MCP tools/list returns tool catalogue", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq(
    "POST",
    {
      "x-caller-id": "test-user",
      "x-workspace-id": "w_test",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    }),
  );
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.jsonrpc, "2.0");
  assert.strictEqual(body.id, 2);
  assert.ok(body.result.tools);
  assert.ok(Array.isArray(body.result.tools));
  assert.ok(body.result.tools.length > 0);

  // Verify known tools exist
  const toolNames = body.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes("radar.search"));
  assert.ok(toolNames.includes("radar.list_agents"));
});

test("MCP tools/call executes a tool", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq(
    "POST",
    {
      "x-caller-id": "test-user",
      "x-workspace-id": "w_test",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "radar.list_agents",
        arguments: { category: "all" },
      },
    }),
  );
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.jsonrpc, "2.0");
  assert.strictEqual(body.id, 3);
  assert.ok(body.result);
  assert.ok(body.result.content);
  assert.ok(Array.isArray(body.result.content));
});

test("MCP rejects unauthenticated requests in fail_closed mode", async () => {
  // Save and override mode
  const originalMode = process.env.RADARMATRIX_RUNTIME_MODE;
  process.env.RADARMATRIX_RUNTIME_MODE = "fail_closed";

  try {
    const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

    const req = createMockReq(
      "POST",
      { "content-type": "application/json" },
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/list",
      }),
    );
    const res = createMockRes();

    await handleMCPRequest(req, res);

    assert.strictEqual(res._statusCode, 401);
    const body = JSON.parse(res._body);
    assert.strictEqual(body.error.code, -32001);
  } finally {
    process.env.RADARMATRIX_RUNTIME_MODE = originalMode;
  }
});

test("MCP rejects invalid JSON", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq(
    "POST",
    {
      "x-caller-id": "test-user",
      "x-workspace-id": "w_test",
      "content-type": "application/json",
    },
    "not valid json",
  );
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 400);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.error.code, -32700);
});

test("MCP rejects unknown method", async () => {
  const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");

  const req = createMockReq(
    "POST",
    {
      "x-caller-id": "test-user",
      "x-workspace-id": "w_test",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "unknown/method",
    }),
  );
  const res = createMockRes();

  await handleMCPRequest(req, res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.error.code, -32601);
});

test("MCP health endpoint returns status", async () => {
  const { handleMCPHealth } = await import("../apps/mcp-server/src/mcp-server.ts");

  const res = createMockRes();
  handleMCPHealth(res);

  assert.strictEqual(res._statusCode, 200);
  const body = JSON.parse(res._body);
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.service, "radarmatrix-mcp");
  assert.strictEqual(body.data.status, "ok");
});

test("MCP rejects browser origins that are not explicitly allowlisted", async () => {
  const previous = process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
  process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = "https://trusted.example";
  try {
    const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");
    const req = createMockReq("OPTIONS", { origin: "https://attacker.example" });
    const res = createMockRes();
    await handleMCPRequest(req, res);
    assert.strictEqual(res._statusCode, 403);
    assert.strictEqual(res._headers["Access-Control-Allow-Origin"], undefined);
  } finally {
    if (previous === undefined) delete process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
    else process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = previous;
  }
});

test("MCP grants browser CORS only to an explicitly allowlisted origin", async () => {
  const previous = process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
  process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = "https://trusted.example";
  try {
    const { handleMCPRequest } = await import("../apps/mcp-server/src/mcp-server.ts");
    const req = createMockReq("OPTIONS", { origin: "https://trusted.example" });
    const res = createMockRes();
    await handleMCPRequest(req, res);
    assert.strictEqual(res._statusCode, 204);
    assert.strictEqual(res._headers["Access-Control-Allow-Origin"], "https://trusted.example");
  } finally {
    if (previous === undefined) delete process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS;
    else process.env.RADARMATRIX_MCP_ALLOWED_ORIGINS = previous;
  }
});
