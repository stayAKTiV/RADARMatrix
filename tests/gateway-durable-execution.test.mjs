process.env.RADARMATRIX_RUNTIME_MODE = "test";
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { RemoteD1ExecutionClient } from "../apps/mcp-server/src/runtime/durable-execution/remote-client.ts";
import { createGatewayAuthorizedExecution } from "../apps/mcp-server/src/runtime/durable-execution/gateway-composition.ts";
const { handleDurableWriteRequest } = await import("../apps/mcp-server/src/mcp-gateway.ts");

function setup({ enabled = true, member = true, role = "editor", scopes = ["radar.write"], roles = [role] } = {}) {
  const calls = [];
  const runtime = {
    enabled,
    async createOrReplay(input) {
      calls.push(input);
      return { status: "COMMITTED", execution_id: input.execution_id,
        value: { kind: "CREATED", execution: input } };
    },
  };
  const membership = {
    isMember: () => member,
    getRole: () => role,
  };
  const principal = {
    caller_id: "founder-1",
    workspace_id: "radar-workspace",
    caller_roles: roles,
    caller_scopes: scopes,
  };
  return { calls, runtime, membership, principal };
}

const input = {
  idempotency_key: "request-001",
  tool: "radar.remember",
  action: "memory.create",
  resource_fingerprint: "resource-fingerprint",
  request_fingerprint: "request-fingerprint",
};

test("creates intent using authenticated actor and workspace, not caller overrides", async () => {
  const state = setup();
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, {
    ...input,
    actor_id: "attacker",
    workspace_id: "other-workspace",
  });
  assert.equal(result.status, "COMMITTED");
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].actor_id, "founder-1");
  assert.equal(state.calls[0].workspace_id, "radar-workspace");
  assert.notEqual(state.calls[0].execution_id, "attacker");
});

test("fails closed when durable execution is disabled", async () => {
  const state = setup({ enabled: false });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.deepEqual(result, { status: "UNAVAILABLE", reason: "durable_execution_disabled" });
  assert.equal(state.calls.length, 0);
});

test("denies missing workspace membership", async () => {
  const state = setup({ member: false });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "workspace_membership_required");
  assert.equal(state.calls.length, 0);
});

test("denies roles that are not editor or admin", async () => {
  const state = setup({ role: "viewer", roles: ["viewer"], scopes: ["radar.write"] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "tool_role_requirement_not_met");
  assert.equal(state.calls.length, 0);
});

test("requires explicit write scope even when role is editor", async () => {
  const state = setup({ scopes: [] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "required_tool_scope_missing");
  assert.equal(state.calls.length, 0);
});

test("denies a role that conflicts with the authoritative membership role", async () => {
  const state = setup({ role: "admin", roles: ["editor"] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "membership_role_mismatch");
  assert.equal(state.calls.length, 0);
});

test("allows admin scope with an authoritative admin role", async () => {
  const state = setup({ role: "admin", roles: ["admin"], scopes: ["radar.write"] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "COMMITTED");
  assert.equal(state.calls.length, 1);
});

test("denies unknown and read-only tools", async () => {
  const state = setup();
  const unknown = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, {
    ...input, tool: "radar.not_a_tool",
  });
  const readOnly = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, {
    ...input, tool: "radar.search",
  });
  assert.equal(unknown.reason, "registered_write_tool_required");
  assert.equal(readOnly.reason, "registered_write_tool_required");
  assert.equal(state.calls.length, 0);
});

test("denies malformed execution identity", async () => {
  const state = setup();
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, {
    ...input, idempotency_key: " ",
  });
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "invalid_execution_identity");
  assert.equal(state.calls.length, 0);
});

test("allows contributor for the registered radar.remember tool", async () => {
  const state = setup({ role: "contributor", roles: ["contributor"], scopes: ["radar.write"] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "COMMITTED");
  assert.equal(state.calls.length, 1);
});

test("does not treat radar.admin as a substitute for the gateway-required radar.write scope", async () => {
  const state = setup({ role: "admin", roles: ["admin"], scopes: ["radar.admin"] });
  const result = await createGatewayAuthorizedExecution(state.runtime, state.membership, state.principal, input);
  assert.equal(result.status, "DENIED");
  assert.equal(result.reason, "required_tool_scope_missing");
  assert.equal(state.calls.length, 0);
});

test("real gateway trust pipeline records a durable intent without executing the provider", async () => {
  const calls = [];
  const runtime = {
    enabled: true,
    async createOrReplay(input) {
      calls.push(input);
      return { status: "COMMITTED", execution_id: input.execution_id };
    },
  };
  const response = await handleDurableWriteRequest({
    tool: "radar.remember",
    params: { workspace_id: "w_dev", content: "durable test memory" },
    context: { caller_id: "admin_123", workspace_id: "w_dev", request_id: "durable-e2e-1" },
  }, runtime);
  assert.equal(response.success, true);
  assert.equal(response.data.status, "intent_recorded");
  assert.equal(response.data.approval_required, true);
  assert.equal(response.data.executed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].actor_id, "admin_123");
  assert.equal(calls[0].workspace_id, "w_dev");
  assert.equal(calls[0].tool, "radar.remember");
});

test("real gateway trust pipeline rejects viewer writes before touching D1", async () => {
  let called = false;
  const runtime = {
    enabled: true,
    async createOrReplay() { called = true; return { status: "COMMITTED", execution_id: "unexpected" }; },
  };
  const response = await handleDurableWriteRequest({
    tool: "radar.remember",
    params: { workspace_id: "w_dev", content: "must not persist" },
    context: { caller_id: "viewer_000", workspace_id: "w_dev", request_id: "durable-e2e-2" },
  }, runtime);
  assert.equal(response.success, false);
  assert.equal(response.error.status, 403);
  assert.equal(called, false);
});

test("production durable write path fails closed when remote D1 is not configured", async () => {
  const runtime = { enabled: false, async createOrReplay() { throw new Error("must not be called"); } };
  const response = await handleDurableWriteRequest({
    tool: "radar.remember",
    params: { workspace_id: "w_dev", content: "not persisted" },
    context: { caller_id: "admin_123", workspace_id: "w_dev", request_id: "durable-e2e-3" },
  }, runtime);
  assert.equal(response.success, false);
  assert.equal(response.error.code, "DURABLE_EXECUTION_UNAVAILABLE");
  assert.equal(response.error.status, 503);
});

test("remote D1 client signs the exact body and timestamp sent to the Worker", async () => {
  const secret = "s".repeat(48);
  let captured;
  const client = new RemoteD1ExecutionClient({
    RADARMATRIX_DURABLE_EXECUTION_ENABLED: "true",
    RADARMATRIX_DURABLE_EXECUTION_URL: "https://execution.example.test/",
    RADARMATRIX_DURABLE_EXECUTION_SECRET: secret,
  }, async (url, options) => {
    captured = { url, options };
    return Response.json({ status: "COMMITTED", execution_id: "execution-1" });
  });
  const result = await client.createOrReplay({
    execution_id: "execution-1", workspace_id: "w_dev", actor_id: "admin_123",
    idempotency_key: "idem-1", tool: "radar.remember", action: "remember.request",
    resource_fingerprint: "resource-hash", request_fingerprint: "request-hash",
  });
  assert.equal(client.enabled, true);
  assert.equal(result.status, "COMMITTED");
  assert.equal(captured.url, "https://execution.example.test/internal/executions");
  const timestamp = captured.options.headers["x-radar-timestamp"];
  const expected = createHmac("sha256", secret).update(timestamp + "." + captured.options.body).digest("hex");
  assert.equal(captured.options.headers["x-radar-signature"], "v1=" + expected);
});

test("remote D1 client remains disabled without explicit feature flag and credentials", async () => {
  const client = new RemoteD1ExecutionClient({
    RADARMATRIX_DURABLE_EXECUTION_ENABLED: "true",
    RADARMATRIX_DURABLE_EXECUTION_URL: "https://execution.example.test",
  }, async () => { throw new Error("network must not be called"); });
  assert.equal(client.enabled, false);
  const result = await client.createOrReplay({
    execution_id: "e", workspace_id: "w", actor_id: "a", idempotency_key: "i",
    tool: "radar.remember", action: "a", resource_fingerprint: "r", request_fingerprint: "f",
  });
  assert.equal(result.status, "STORAGE_UNAVAILABLE");
});
