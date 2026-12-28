/**
 * Master Intelligence Execution Engine Tests
 *
 * Covers the real execution path: provider-backed invocation, task lifecycle,
 * retries, cancellation, approval gating, receipts, persistent history and
 * honest failure reporting. No simulated success is accepted.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createExecutionEngine } = require('../apps/mcp-server/src/runtime/master-intelligence-execution.cjs');
const { createModelReceiptLog } = require('../apps/mcp-server/src/runtime/model-receipts.cjs');

function makeFixture({ invokeModel, maxAttempts = 2 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mi-exec-'));
  const queue = createTaskQueue({
    filePath: join(dir, 'tasks.json'),
    baseMs: 1,
    maxMs: 5,
    random: () => 1,
    leaseMs: 30000,
    maxAttempts,
  });
  const receiptLog = createModelReceiptLog({ filePath: join(dir, 'receipts.ndjson') });
  const engine = createExecutionEngine({
    queue,
    receiptLog,
    historyPath: join(dir, 'history.json'),
    invokeModel: invokeModel || (async () => ({
      invoked: true,
      content: 'A concrete answer from the model.',
      providerId: 'test-provider',
      model: 'test-model',
      latencyMs: 12,
      attempts: [{ providerId: 'test-provider', model: 'test-model', ok: true }],
    })),
  });
  return { dir, queue, receiptLog, engine };
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  await check('E1: a normal request executes through a real model invocation and completes', async () => {
    const f = makeFixture();
    try {
      const record = await f.engine.execute('implement the repository integration for the release calendar');
      assert.equal(record.status, 'COMPLETED');
      assert.ok(record.tasks.length >= 1);
      assert.ok(record.tasks.every((t) => t.status === 'COMPLETED'));
      assert.ok(record.results.some((r) => r.output && r.output.content === 'A concrete answer from the model.'));
      assert.equal(record.results[0].output.providerId, 'test-provider');
      assert.equal(record.results[0].verification.outputTrust, 'UNVERIFIED_MODEL_OUTPUT');
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E2: a provider failure is reported as FAILED, never as success', async () => {
    const f = makeFixture({
      invokeModel: async () => ({ invoked: false, reason: 'ALL_PROVIDERS_FAILED', attempts: [{ ok: false, code: 'PROVIDER_HTTP_ERROR' }] }),
    });
    try {
      const record = await f.engine.execute('implement the repository integration for analytics');
      assert.equal(record.status, 'FAILED');
      assert.ok(record.error);
      assert.ok(record.tasks.every((t) => t.status === 'DEAD_LETTER' || t.status === 'FAILED'));
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E3: a consequential request stops at the approval gate and does not invoke the model', async () => {
    let invocations = 0;
    const f = makeFixture({
      invokeModel: async () => { invocations += 1; return { invoked: true, content: 'should not run', providerId: 'p', model: 'm', latencyMs: 1, attempts: [] }; },
    });
    try {
      const record = await f.engine.execute('publish the website to production');
      assert.equal(record.status, 'AWAITING_APPROVAL');
      assert.equal(record.requiresApproval, true);
      assert.equal(invocations, 0);
      assert.ok(record.tasks.every((t) => t.status === 'QUEUED'));
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E4: founder approval releases the gate and executes the task', async () => {
    let invocations = 0;
    const f = makeFixture({
      invokeModel: async () => { invocations += 1; return { invoked: true, content: 'approved output', providerId: 'p', model: 'm', latencyMs: 1, attempts: [] }; },
    });
    try {
      const record = await f.engine.execute('publish the website to production');
      assert.equal(record.status, 'AWAITING_APPROVAL');
      const approved = await f.engine.approve(record.requestId, { approvedBy: 'founder' });
      assert.equal(approved.approved, true);
      assert.equal(invocations, 1);
      assert.equal(approved.record.status, 'COMPLETED');
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E5: founder rejection cancels the gated task without invoking the model', async () => {
    let invocations = 0;
    const f = makeFixture({
      invokeModel: async () => { invocations += 1; return { invoked: true, content: 'x', providerId: 'p', model: 'm', latencyMs: 1, attempts: [] }; },
    });
    try {
      const record = await f.engine.execute('delete the repository database');
      const rejected = f.engine.reject(record.requestId, { rejectedBy: 'founder', reason: 'no' });
      assert.equal(rejected.rejected, true);
      assert.equal(invocations, 0);
      assert.equal(rejected.record.status, 'REJECTED');
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E6: cancellation marks the request CANCELLED and cancels queued tasks', async () => {
    const f = makeFixture();
    try {
      const record = await f.engine.execute('publish the website to production');
      const cancelled = f.engine.cancel(record.requestId, { reason: 'founder cancelled' });
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.record.status, 'CANCELLED');
      assert.ok(cancelled.cancelledTasks.length >= 1);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E7: a transient provider failure is retried and can succeed on the second attempt', async () => {
    let calls = 0;
    const f = makeFixture({
      invokeModel: async () => {
        calls += 1;
        if (calls === 1) return { invoked: false, reason: 'ALL_PROVIDERS_FAILED', attempts: [{ ok: false, code: 'PROVIDER_HTTP_ERROR' }] };
        return { invoked: true, content: 'second attempt succeeded', providerId: 'p', model: 'm', latencyMs: 1, attempts: [] };
      },
    });
    try {
      const record = await f.engine.execute('implement the repository integration for the analytics dashboard');
      assert.equal(record.status, 'COMPLETED');
      assert.ok(calls >= 2);
      assert.ok(record.tasks.some((t) => t.attempts >= 2));
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E8: every model invocation produces a hash-chained receipt', async () => {
    const f = makeFixture();
    try {
      await f.engine.execute('implement the repository integration for the analytics dashboard');
      const receipts = f.receiptLog.list();
      assert.ok(receipts.length >= 1);
      assert.equal(receipts[0].invoked, true);
      assert.equal(receipts[0].providerId, 'test-provider');
      assert.equal(f.receiptLog.verify().intact, true);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E9: request history persists to disk and survives a new engine instance', async () => {
    const f = makeFixture();
    try {
      const record = await f.engine.execute('implement the repository integration for the analytics dashboard');
      const historyFile = join(f.dir, 'history.json');
      assert.ok(existsSync(historyFile));
      const parsed = JSON.parse(readFileSync(historyFile, 'utf8'));
      assert.ok(parsed.requests.some((r) => r.requestId === record.requestId));

      const second = createExecutionEngine({
        queue: f.queue,
        receiptLog: f.receiptLog,
        historyPath: historyFile,
        invokeModel: async () => ({ invoked: true, content: 'x', providerId: 'p', model: 'm', latencyMs: 1, attempts: [] }),
      });
      const listed = second.listHistory();
      assert.ok(listed.some((r) => r.requestId === record.requestId));
      assert.equal(second.status(record.requestId).record.requestId, record.requestId);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E10: an empty request is rejected', async () => {
    const f = makeFixture();
    try {
      await assert.rejects(() => f.engine.execute('   '), /non-empty request/i);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  await check('E11: health reports queue and receipt state honestly', async () => {
    const f = makeFixture();
    try {
      const health = f.engine.health();
      assert.equal(health.ok, true);
      assert.equal(health.receiptsIntact, true);
      assert.ok(health.queue);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  console.log(`Master Intelligence Execution tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
