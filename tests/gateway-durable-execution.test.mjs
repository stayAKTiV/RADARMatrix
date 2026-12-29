import test from "node:test";
import assert from "node:assert/strict";
import { createGatewayAuthorizedExecution } from "../apps/mcp-server/src/runtime/durable-execution/gateway-composition.ts";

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
