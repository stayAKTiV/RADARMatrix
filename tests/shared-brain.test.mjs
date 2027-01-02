import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrainService } = require('../apps/mcp-server/src/runtime/master-intelligence.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function tempDir() { return mkdtempSync(join(tmpdir(), 'shared-brain-')); }

test('workspace memory is real, searchable and isolated', () => {
  const brain = createBrainService({ runtimeMode: 'test' });
  const written = brain.handleTool('radar.remember', { workspace_id: 'w_one', content: 'release radar' });
  assert.ok(written.memory_id);
  assert.equal(written.immutable, true);
  const found = brain.handleTool('radar.search', { workspace_id: 'w_one', query: 'release' });
  assert.equal(found.total, 1);
  assert.equal(found.results[0].id, written.memory_id);
  const other = brain.handleTool('radar.search', { workspace_id: 'w_two', query: 'release' });
  assert.equal(other.total, 0);
});

test('decisions are persisted and recalled with provenance', () => {
  const brain = createBrainService({ runtimeMode: 'test' });
  const written = brain.handleTool('radar.record_decision', { workspace_id: 'w_one', decision: 'ship', rationale: 'verified' });
  const recalled = brain.handleTool('radar.recall', { workspace_id: 'w_one' });
  assert.equal(recalled.decisions.length, 1);
  assert.equal(recalled.decisions[0].decision_id, written.memory_id);
  assert.equal(recalled.decisions[0].rationale, 'verified');
  assert.equal(recalled.decisions[0].immutable, true);
});

test('unknown projects and entities fail instead of returning placeholders', () => {
  const brain = createBrainService({ runtimeMode: 'test' });
  assert.throws(() => brain.handleTool('radar.get_project', { workspace_id: 'w_one', project_id: 'missing' }), (error) => error.code === 'PROJECT_NOT_FOUND');
  assert.throws(() => brain.handleTool('radar.get_entity', { workspace_id: 'w_one', project_id: 'missing', entity_id: 'missing' }), (error) => error.code === 'PROJECT_NOT_FOUND');
});

test('task dispatch is idempotent, workspace scoped and never claims execution', () => {
  const dir = tempDir();
  try {
    const queue = createTaskQueue({ filePath: join(dir, 'tasks.json') });
    const brain = createBrainService({ queue, runtimeMode: 'test' });
    const context = { caller_id: 'founder', workspace_id: 'w_one', caller_scopes: ['radar.write'] };
    const input = { workspace_id: 'w_one', goal: 'debug the api', idempotency_key: 'dispatch-1', actor_id: 'forged', permissions: ['radar.admin'] };
    const first = brain.handleTool('radar.dispatch_task', input, context);
    const second = brain.handleTool('radar.dispatch_task', input, context);
    assert.equal(first.task_id, second.task_id);
    assert.equal(second.idempotent_replay, true);
    assert.equal(first.executed, false);
    assert.equal(first.requires_approval, false);
    const dispatched = brain.handleTool('radar.get_task', { workspace_id: 'w_one', task_id: first.task_id });
    assert.equal(dispatched.envelope.workspaceId, 'w_one');
    assert.equal(dispatched.envelope.actor, 'founder');
    assert.equal(dispatched.envelope.idempotencyKey, 'dispatch-1');
    assert.deepEqual(dispatched.envelope.permissions, []);
    assert.throws(() => brain.handleTool('radar.dispatch_task', { ...input, idempotency_key: 'missing-context' }), (error) => error.code === 'AUTHENTICATED_PRINCIPAL_REQUIRED');
    assert.throws(() => brain.handleTool('radar.get_task', { workspace_id: 'w_two', task_id: first.task_id }), (error) => error.code === 'TASK_NOT_FOUND');
    const cancelled = brain.handleTool('radar.cancel_task', { workspace_id: 'w_one', task_id: first.task_id });
    assert.equal(cancelled.status, 'CANCELLED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chat uses the injected governed executor and reports approval honestly', async () => {
  const brain = createBrainService({
    runtimeMode: 'test',
    execute: async (message, options) => ({
      status: 'COMPLETED',
      results: [{ status: 'COMPLETED', output: { output: { content: `reply:${message}`, providerId: 'mock', model: 'test-model', latencyMs: 1, attempts: [] } } }],
      options,
    }),
  });
  const result = await brain.chat({ workspace_id: 'w_one', message: 'hello' });
  assert.equal(result.reply, 'reply:hello');
  assert.equal(result.providerId, 'mock');
  const approvalBrain = createBrainService({
    runtimeMode: 'test',
    execute: async () => ({ status: 'AWAITING_APPROVAL', results: [] }),
  });
  const approval = await approvalBrain.chat({ workspace_id: 'w_one', message: 'publish' });
  assert.equal(approval.status, 'AWAITING_APPROVAL');
  assert.equal(approval.approval_required, true);
  await assert.rejects(() => createBrainService({ runtimeMode: 'test' }).chat({ workspace_id: 'w_one', message: 'hello' }), (error) => error.code === 'NOT_IMPLEMENTED');
});

test('integration health never assumes availability', () => {
  const brain = createBrainService({ runtimeMode: 'test' });
  const integrations = brain.handleTool('radar.list_integrations', { workspace_id: 'w_one' }).integrations;
  assert.ok(integrations.length > 0);
  const health = brain.handleTool('radar.check_integration', { workspace_id: 'w_one', integration_id: integrations[0].id });
  assert.equal(health.available, false);
  assert.equal(health.status, 'UNKNOWN');
  assert.equal(health.reason, 'LIVE_CHECK_NOT_CONFIGURED');
});

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}: ${error.stack || error.message}`);
    }
  }
  console.log(`Shared brain tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  if (result.failed) process.exit(1);
}
