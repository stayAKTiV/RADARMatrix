import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  generateEd25519KeyPair,
  issueGatewayToken,
} from "../apps/mcp-server/src/auth/token-service.ts";

async function availablePort() {
  const server = createNetServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHealth(baseUrl, child, logs) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Matrix API exited during startup: ${logs()}`);
    try {
      const response = await fetch(`${baseUrl}/mcp/health`);
      if (response.ok) return;
    } catch { }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Matrix API did not become healthy: ${logs()}`);
}

function mintToken(keys, issuer, audience, subject, scope) {
  const now = Math.floor(Date.now() / 1000);
  return issueGatewayToken({
    sub: subject,
    iss: issuer,
    aud: audience,
    iat: now,
    exp: now + 3600,
    jti: randomUUID(),
    token_use: "access",
    scope,
  }, keys.privateKeyPem);
}

async function connectClient(baseUrl, token) {
  const client = new Client({ name: "production-smoke-client", version: "1.0.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        authorization: `Bearer ${token}`,
        "x-workspace-id": "w_dev",
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
}

test("production MCP verifies signed scopes and shared revocation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "radarmatrix-production-mcp-"));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const issuer = `${baseUrl}/oauth`;
  const audience = "radarmatrix-production-test";
  const keys = generateEd25519KeyPair();
  const membershipFile = join(directory, "membership.json");
  const storeFile = join(directory, "oauth-store.json");
  writeFileSync(membershipFile, JSON.stringify({
    agent_production: [{ workspace: "w_dev", role: "editor" }],
  }));
  let logs = "";
  const child = spawn(process.execPath, ["apps/matrix-api/server.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      CF_ACCESS_TEAM_DOMAIN: "",
      CF_ACCESS_AUD: "",
      CF_ACCESS_ALLOWED_EMAIL: "",
      RADARMATRIX_RUNTIME_MODE: "production",
      RADARMATRIX_PUBLIC_URL: baseUrl,
      RADARMATRIX_OAUTH_ISSUER: issuer,
      RADARMATRIX_MCP_RESOURCE_URL: `${baseUrl}/mcp`,
      RADARMATRIX_AUDIENCE: audience,
      RADARMATRIX_AUTH_PRIVATE_KEY: keys.privateKeyPem,
      RADARMATRIX_AUTH_PUBLIC_KEY: keys.publicKeyPem,
      RADARMATRIX_MEMBERSHIP_FILE: membershipFile,
      RADARMATRIX_OAUTH_STORE_FILE: storeFile,
      RADARMATRIX_OAUTH_CLIENTS: JSON.stringify([{
        client_id: "production-client",
        client_name: "Production Test Client",
        redirect_uris: ["http://127.0.0.1/callback"],
        agent_id: "agent_production",
        workspace_id: "w_dev",
        scopes: ["radar.read", "radar.write"],
      }]),
      RADARMATRIX_TRUST_PROXY: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => { logs += chunk.toString(); });
  child.stderr.on("data", (chunk) => { logs += chunk.toString(); });
  let readSession;
  let writeSession;
  try {
    await waitForHealth(baseUrl, child, () => logs);
    const readToken = mintToken(keys, issuer, audience, "agent_production", "radar.read");
    readSession = await connectClient(baseUrl, readToken);
    assert.ok(readSession.transport.sessionId);
    const tools = await readSession.client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === "radar.search"));
    const search = await readSession.client.callTool({
      name: "radar.search",
      arguments: { workspace_id: "w_dev", query: "radar" },
    });
    assert.notEqual(search.isError, true);
    const forbiddenWrite = await readSession.client.callTool({
      name: "radar.remember",
      arguments: { workspace_id: "w_dev", content: "must not be written" },
    });
    assert.equal(forbiddenWrite.isError, true);
    assert.match(forbiddenWrite.content[0].text, /FORBIDDEN/);

    const writeToken = mintToken(keys, issuer, audience, "agent_production", "radar.write");
    writeSession = await connectClient(baseUrl, writeToken);
    const allowedWrite = await writeSession.client.callTool({
      name: "radar.remember",
      arguments: { workspace_id: "w_dev", content: "authorized write" },
    });
    // OAuth authorization succeeds, but production writes remain fail-closed
    // until the separately deployed D1 Worker and server-held bridge secret exist.
    assert.equal(allowedWrite.isError, true);
    assert.match(allowedWrite.content[0].text, /DURABLE_EXECUTION_UNAVAILABLE/);

    const store = JSON.parse(readFileSync(storeFile, "utf8"));
    const readClaims = JSON.parse(Buffer.from(readToken.split(".")[1], "base64url").toString("utf8"));
    store.revokedAccessTokens.push(readClaims.jti);
    writeFileSync(storeFile, JSON.stringify(store));
    const revokedResponse = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${readToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-workspace-id": "w_dev",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "revocation-test", version: "1.0.0" } } }),
    });
    assert.equal(revokedResponse.status, 401);
  } finally {
    if (readSession) {
      await readSession.client.close().catch(() => undefined);
      await readSession.transport.close().catch(() => undefined);
    }
    if (writeSession) {
      await writeSession.client.close().catch(() => undefined);
      await writeSession.transport.close().catch(() => undefined);
    }
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
