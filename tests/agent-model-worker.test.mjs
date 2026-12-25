import assert from "node:assert/strict";
import { createAgentPrepareExecutor, createWorker } from "../apps/mcp-server/src/runtime/worker.cjs";

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function fakeRegistry(preparedResult) {
  return {
    get(id) {
      if (id !== "test-agent") throw new Error("unknown agent");
      return {
        validate: () => ({ valid: true, errors: [] }),
        execute: async () => preparedResult,
      };
    },
  };
}

test("agent.prepare invokes the adapter model path and reports no side effects", async () => {
  const executor = createAgentPrepareExecutor({
    adapterRegistry: fakeRegistry({
      status: "MODEL_RESPONSE",
      execution: { started: true, modelInvoked: true, sideEffectsPerformed: false },
      output: "A proposed work plan",
    }),
    now: () => new Date("2026-12-25T00:00:00.000Z"),
  });
  const result = await executor({ id: "task-1", agentId: "test-agent", input: { request: "prepare" } });
  assert.equal(result.modelInvoked, true);
  assert.equal(result.execution.modelInvoked, true);
  assert.equal(result.execution.sideEffectsPerformed, false);
  assert.equal(result.verification.outputTrust, "UNVERIFIED_MODEL_OUTPUT");
  assert.equal(result.verification.passed, true);
});

test("agent.prepare truthfully reports provider-unavailable fallback", async () => {
  const executor = createAgentPrepareExecutor({
    adapterRegistry: fakeRegistry({
      status: "PLANNED",
      execution: { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: "NO_PROVIDER" },
    }),
  });
  const result = await executor({ id: "task-2", agentId: "test-agent", input: { request: "prepare" } });
  assert.equal(result.modelInvoked, false);
  assert.equal(result.execution.started, false);
  assert.equal(result.execution.reason, "NO_PROVIDER");
  assert.equal(result.verification.outputTrust, "UNVERIFIED_MODEL_OUTPUT");
});

test("agent.prepare rejects an unknown agent before model invocation", async () => {
  const executor = createAgentPrepareExecutor({ adapterRegistry: fakeRegistry({ status: "MODEL_RESPONSE" }) });
  await assert.rejects(
    () => executor({ id: "task-3", agentId: "missing-agent", input: {} }),
    (error) => error.code === "UNKNOWN_AGENT",
  );
});

test("worker dispatches agent.prepare tasks through the model-backed executor", async () => {
  const task = { id: "task-4", kind: "agent.prepare", agentId: "test-agent", input: { request: "prepare" }, requiresApproval: false };
  let claimed = false;
  let completed = null;
  const queue = {
    async claimNext() { if (claimed) return null; claimed = true; return task; },
    async advanceCycle() { return true; },
    async complete(_id, value) { completed = value; return { status: "COMPLETED", verification: value.verification }; },
    async get() { return { cycleStage: "CONTINUE", status: "COMPLETED" }; },
  };
  const executor = createAgentPrepareExecutor({
    adapterRegistry: fakeRegistry({
      status: "MODEL_RESPONSE",
      execution: { started: true, modelInvoked: true, sideEffectsPerformed: false },
      output: "Prepared response",
    }),
  });
  const worker = createWorker({ queue, workerId: "worker-test", executors: { "agent.prepare": executor } });
  const report = await worker.runOnce();
  assert.equal(report.outcome, "completed");
  assert.equal(report.modelInvoked, true);
  assert.equal(completed.result.status, "MODEL_RESPONSE");
  assert.equal(completed.verification.outputTrust, "UNVERIFIED_MODEL_OUTPUT");
});

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log("  ✓ " + name);
    } catch (error) {
      failed += 1;
      console.log("  ✗ " + name + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  console.log("\nAgent model worker tests: " + passed + " passed, " + failed + " failed");
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
