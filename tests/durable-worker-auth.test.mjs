import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import worker from "../apps/mcp-server/src/runtime/durable-execution/worker-entry.ts";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = "gateway-shared-secret-for-worker-tests-000000000000";
const execution = {
  execution_id: "execution-test-1",
  workspace_id: "workspace-test",
  actor_id: "founder-test",
  idempotency_key: "idempotency-test",
  tool: "radar.remember",
  action: "remember.request",
  resource_fingerprint: "resource-hash",
  request_fingerprint: "request-hash",
};

function signedRequest({ timestamp = String(Date.now()), body = JSON.stringify({ execution }), key = secret } = {}) {
  const signature = createHmac("sha256", key).update(timestamp + "." + body).digest("hex");
  return new Request("https://worker.example.test/internal/executions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-radar-timestamp": timestamp,
      "x-radar-signature": "v1=" + signature,
    },
    body,
  });
}

test("Worker rejects internal execution when feature flag or shared secret is absent", async () => {
  const response = await worker.fetch(signedRequest(), {
    DURABLE_EXECUTION_ENABLED: "false",
    GATEWAY_SHARED_SECRET: secret,
  });
  assert.equal(response.status, 503);
});

test("Worker rejects a forged HMAC signature before accessing D1", async () => {
  const request = signedRequest({ key: "wrong-secret-that-is-long-enough-for-test" });
  const response = await worker.fetch(request, {
    DURABLE_EXECUTION_ENABLED: "true",
    GATEWAY_SHARED_SECRET: secret,
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized_gateway_request" });
});

test("Worker rejects stale signed requests", async () => {
  const stale = String(Date.now() - 120_000);
  const response = await worker.fetch(signedRequest({ timestamp: stale }), {
    DURABLE_EXECUTION_ENABLED: "true",
    GATEWAY_SHARED_SECRET: secret,
  });
  assert.equal(response.status, 401);
});

test("Worker authenticates a correctly signed gateway envelope but remains unavailable without D1", async () => {
  const response = await worker.fetch(signedRequest(), {
    DURABLE_EXECUTION_ENABLED: "true",
    GATEWAY_SHARED_SECRET: secret,
    GRANT_INTEGRITY_SECRET: "integrity-secret-that-is-long-enough-for-test",
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "durable_execution_unavailable" });
});

test("Worker exposes no other execution HTTP paths", async () => {
  const response = await worker.fetch(new Request("https://worker.example.test/internal/admin", { method: "POST" }), {
    DURABLE_EXECUTION_ENABLED: "true",
    GATEWAY_SHARED_SECRET: secret,
  });
  assert.equal(response.status, 404);
});
