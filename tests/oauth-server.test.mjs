import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createOAuthService,
} from "../apps/mcp-server/src/auth/oauth-server.ts";
import {
  generateEd25519KeyPair,
  verifyGatewayToken,
  createFileTokenDenylist,
} from "../apps/mcp-server/src/auth/token-service.ts";

const redirectUri = "http://127.0.0.1/callback";
const verifier = "test-verifier-abcdefghijklmnopqrstuvwxyz-0123456789";
const challenge = createHash("sha256").update(verifier).digest("base64url");

function form(values) {
  return new URLSearchParams(values).toString();
}

async function harness(options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "radarmatrix-oauth-"));
  const keys = generateEd25519KeyPair();
  const membershipFile = join(directory, "membership.json");
  const storeFile = join(directory, "oauth-store.json");
  writeFileSync(membershipFile, JSON.stringify({
    agent_test: [{ workspace: "w_dev", role: "editor" }],
  }));
  const config = {
    issuer: "http://127.0.0.1/oauth",
    resource: "http://127.0.0.1/mcp",
    audience: "radarmatrix-test",
    privateKeyPem: keys.privateKeyPem,
    publicKeyPem: keys.publicKeyPem,
    membershipFile,
    storeFile,
    now: () => Math.floor(Date.now() / 1000),
    clients: [
      {
        client_id: "client_test",
        client_name: "Test Client",
        redirect_uris: [redirectUri],
        agent_id: "agent_test",
        workspace_id: "w_dev",
        scopes: ["radar.read", "radar.write"],
      },
      {
        client_id: "client_no_membership",
        client_name: "No Membership Client",
        redirect_uris: [redirectUri],
        agent_id: "agent_unknown",
        workspace_id: "w_dev",
        scopes: ["radar.read"],
      },
    ],
    ...options,
  };
  const service = createOAuthService({
    config,
    authenticateFounder: async (req) => req.headers["x-founder"] === "yes" ? { email: "founder@example.com" } : null,
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (url.pathname === "/oauth/authorize") return await service.handleAuthorize(req, res, url);
      if (url.pathname === "/oauth/approve") return await service.handleApprove(req, res);
      if (url.pathname === "/oauth/token") return await service.handleToken(req, res);
      if (url.pathname === "/oauth/revoke") return await service.handleRevoke(req, res);
      res.writeHead(404);
      res.end();
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "server_error" }));
      } else {
        res.end();
      }
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    config,
    keys,
    storeFile,
    directory,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

async function authorize(baseUrl, clientId = "client_test", extra = {}, founder = true) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: clientId === "client_no_membership" ? "radar.read" : "radar.read radar.write",
    state: "state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: "http://127.0.0.1/mcp",
    ...extra,
  });
  const response = await fetch(`${baseUrl}/oauth/authorize?${params}`, {
    headers: founder ? { "x-founder": "yes" } : {},
  });
  const body = await response.text();
  return {
    response,
    body,
    requestId: body.match(/name="request_id" value="([^"]+)"/)?.[1],
    consentToken: body.match(/name="consent_token" value="([^"]+)"/)?.[1],
  };
}

async function approve(baseUrl, requestId, consentToken, decision = "approve") {
  return fetch(`${baseUrl}/oauth/approve`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-founder": "yes",
    },
    body: form({ request_id: requestId, consent_token: consentToken, decision }),
  });
}

async function tokenRequest(baseUrl, values) {
  return fetch(`${baseUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form(values),
  });
}

async function completeAuthorization(baseUrl, clientId = "client_test") {
  const authorization = await authorize(baseUrl, clientId);
  assert.equal(authorization.response.status, 200);
  assert.ok(authorization.requestId);
  assert.ok(authorization.consentToken);
  const approval = await approve(baseUrl, authorization.requestId, authorization.consentToken);
  assert.equal(approval.status, 302);
  const location = new URL(approval.headers.get("location"));
  assert.equal(location.searchParams.get("state"), "state-123");
  const code = location.searchParams.get("code");
  assert.ok(code);
  const response = await tokenRequest(baseUrl, {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  assert.equal(response.status, 200);
  const tokens = await response.json();
  return { ...authorization, code, tokens, approval };
}

test("authorization code flow requires founder consent and S256 PKCE", async () => {
  const h = await harness();
  try {
    const missingFounder = await authorize(h.baseUrl, "client_test", {}, false);
    assert.equal(missingFounder.response.status, 401);

    const authorization = await authorize(h.baseUrl);
    assert.equal(authorization.response.status, 200);
    const badConsent = await approve(h.baseUrl, authorization.requestId, "wrong-consent");
    assert.equal(badConsent.status, 400);

    const approval = await approve(h.baseUrl, authorization.requestId, authorization.consentToken);
    assert.equal(approval.status, 302);
    const code = new URL(approval.headers.get("location")).searchParams.get("code");
    const wrongVerifier = await tokenRequest(h.baseUrl, {
      grant_type: "authorization_code",
      client_id: "client_test",
      code,
      redirect_uri: redirectUri,
      code_verifier: "wrong-verifier",
    });
    assert.equal(wrongVerifier.status, 400);
    assert.equal((await wrongVerifier.json()).error, "invalid_grant");

    const response = await tokenRequest(h.baseUrl, {
      grant_type: "authorization_code",
      client_id: "client_test",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    assert.equal(response.status, 200);
    const tokens = await response.json();
    const claims = verifyGatewayToken(tokens.access_token, h.keys.publicKeyPem, {
      issuer: h.config.issuer,
      audience: h.config.audience,
      requiredTokenUse: "access",
    });
    assert.equal(claims.sub, "agent_test");
    assert.equal(claims.scope, "radar.read radar.write");

    const replay = await tokenRequest(h.baseUrl, {
      grant_type: "authorization_code",
      client_id: "client_test",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    assert.equal(replay.status, 400);
  } finally {
    await h.close();
  }
});

test("refresh tokens rotate and old access and refresh tokens are rejected", async () => {
  const h = await harness();
  try {
    const { tokens } = await completeAuthorization(h.baseUrl);
    const rotatedResponse = await tokenRequest(h.baseUrl, {
      grant_type: "refresh_token",
      client_id: "client_test",
      refresh_token: tokens.refresh_token,
    });
    assert.equal(rotatedResponse.status, 200);
    const rotated = await rotatedResponse.json();
    assert.notEqual(rotated.refresh_token, tokens.refresh_token);

    const oldRefresh = await tokenRequest(h.baseUrl, {
      grant_type: "refresh_token",
      client_id: "client_test",
      refresh_token: tokens.refresh_token,
    });
    assert.equal(oldRefresh.status, 400);

    const denylist = createFileTokenDenylist(h.storeFile);
    assert.equal(verifyGatewayToken(tokens.access_token, h.keys.publicKeyPem, {
      issuer: h.config.issuer,
      audience: h.config.audience,
      requiredTokenUse: "access",
      isDenied: (jti) => denylist.has(jti),
    }), null);
    assert.ok(verifyGatewayToken(rotated.access_token, h.keys.publicKeyPem, {
      issuer: h.config.issuer,
      audience: h.config.audience,
      requiredTokenUse: "access",
      isDenied: (jti) => denylist.has(jti),
    }));
  } finally {
    await h.close();
  }
});

test("revocation disables refresh and access tokens", async () => {
  const h = await harness();
  try {
    const { tokens } = await completeAuthorization(h.baseUrl);
    const revoke = await fetch(`${h.baseUrl}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form({ client_id: "client_test", token: tokens.refresh_token }),
    });
    assert.equal(revoke.status, 200);
    const refresh = await tokenRequest(h.baseUrl, {
      grant_type: "refresh_token",
      client_id: "client_test",
      refresh_token: tokens.refresh_token,
    });
    assert.equal(refresh.status, 400);
    const denylist = createFileTokenDenylist(h.storeFile);
    assert.equal(verifyGatewayToken(tokens.access_token, h.keys.publicKeyPem, {
      issuer: h.config.issuer,
      audience: h.config.audience,
      requiredTokenUse: "access",
      isDenied: (jti) => denylist.has(jti),
    }), null);
  } finally {
    await h.close();
  }
});

test("founder rejection and missing workspace membership cannot issue codes", async () => {
  const h = await harness();
  try {
    const rejected = await authorize(h.baseUrl);
    const rejection = await approve(h.baseUrl, rejected.requestId, rejected.consentToken, "reject");
    assert.equal(rejection.status, 302);
    assert.equal(new URL(rejection.headers.get("location")).searchParams.get("error"), "access_denied");

    const noMembership = await authorize(h.baseUrl, "client_no_membership");
    assert.equal(noMembership.response.status, 200);
    const approval = await approve(h.baseUrl, noMembership.requestId, noMembership.consentToken);
    assert.equal(approval.status, 403);
    assert.equal(approval.headers.get("location"), null);
  } finally {
    await h.close();
  }
});

test("OAuth endpoints enforce bounded rate limits", async () => {
  const h = await harness({ rateLimit: { maxRequests: 1, windowMs: 60_000 } });
  try {
    const first = await authorize(h.baseUrl);
    assert.equal(first.response.status, 200);
    const second = await authorize(h.baseUrl);
    assert.equal(second.response.status, 429);
    assert.ok(Number(second.response.headers.get("retry-after")) >= 1);
  } finally {
    await h.close();
  }
});

test("corrupt OAuth state fails closed instead of resetting revocation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "radarmatrix-oauth-corrupt-"));
  try {
    const storeFile = join(directory, "store.json");
    writeFileSync(storeFile, "not json");
    assert.equal(createFileTokenDenylist(join(directory, "missing-store.json")).has("token-id"), true);
    const keys = generateEd25519KeyPair();
    const membershipFile = join(directory, "membership.json");
    writeFileSync(membershipFile, "{}");
    assert.throws(() => createOAuthService({
      config: {
        issuer: "http://127.0.0.1/oauth",
        resource: "http://127.0.0.1/mcp",
        audience: "radarmatrix-test",
        privateKeyPem: keys.privateKeyPem,
        publicKeyPem: keys.publicKeyPem,
        membershipFile,
        storeFile,
        clients: [],
      },
      authenticateFounder: async () => null,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
