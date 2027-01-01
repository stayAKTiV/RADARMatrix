/**
 * Event-Driven Automation — Directive Acceptance Tests (Phase E)
 *
 * The directive's minimum end-to-end acceptance scenarios, executed as
 * named acceptance tests against the REAL components (webhook gateway,
 * D1 adapters over SQLite, existing worker.cjs, founder controls,
 * Control Centre):
 *
 *   A1  Signed GitHub webhook → verify → normalize → persist → dedup →
 *       dispatch → consume → route → skills → durable task → execute →
 *       verify → persist outcome → audit → Control Centre status;
 *       replay creates NO duplicate task.
 *   A2  Temporary provider outage → bounded retry → eventual completion.
 *   A3  Permanent authentication failure → immediate dead letter, never
 *       retried.
 *   A4  Worker interruption → expired-lease recovery → another worker
 *       resumes and completes.
 *   A5  Unauthorized public/consequential action is blocked (founder
 *       controls default-deny; durable-execution surface stays closed).
 *   A6  Emergency stop → consequential execution stays paused while
 *       read-only monitoring remains available.
 *
 * These are local acceptance tests. They do NOT claim Cloudflare
 * deployment, live webhooks or 24/7 operation.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
const { createFounderControls } = require('../apps/mcp-server/src/runtime/founder-controls.cjs');
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const loopEngine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');

const { createD1EventStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-event-store.ts');
const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
const { createD1OperationsStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-operations.ts');

const SECRET = 'acceptance-github-secret';
const MIGRATIONS = [
  '../apps/mcp-server/migrations/0002_event_gateway.sql',
  '../apps/mcp-server/migrations/0003_agent_operations.sql',
  '../apps/mcp-server/migrations/0008_canonical_task_envelope.sql',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) { const row = db.prepare(sql).get(...values); if (!row) return null; return column ? row[column] : row; },
    };
    return statement;
  }
  return { db, prepare, async batch() { throw new Error('not implemented'); }, async exec(sql) { db.exec(sql); } };
}

function freshPipeline() {
  const shim = createSqliteD1();
  for (const migration of MIGRATIONS) shim.db.exec(migration);
  const stores = createD1EventStore(shim, {});
  const operations = createD1OperationsStore(shim, { authorizer: async ({ actorId }) => actorId === 'founder' });
  const queue = createD1TaskQueue(shim, { random: () => 0.5, controls: operations.controls });
  const gateway = createWebhookGateway({
    inbox: stores.inbox, idempotency: stores.idempotency, audit: stores.audit,
    taskQueue: queue, controls: operations.controls,
    providerConfigs: { github: { secret: SECRET } },
  });
  return { shim, stores, queue, operations, gateway };
}

function signedPush(deliveryId) {
  const payload = { ref: 'refs/heads/main', repository: { full_name: 'stayAKTiV/RADARMatrix' }, commits: [{ id: 'abc123', message: 'acceptance commit' }] };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
  return {
    provider: 'github', method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': `sha256=${signature}`,
      'x-github-delivery': deliveryId,
      'x-github-event': 'push',
    },
    rawBody,
  };
}

function successfulExecutor() {
  return async (task) => ({
    output: { planId: `plan_${task.id}`, status: 'PLANNED' },
    modelInvoked: false,
    execution: { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: 'acceptance_deterministic_plan' },
    verification: { passed: true, checks: [{ check: 'acceptance', passed: true }] },
  });
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; console.log(`  PASS ${name}`); } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  await checkAsync('A1: signed webhook → full pipeline → Control Centre status; replay creates no duplicate', async () => {
    const { stores, queue, gateway } = freshPipeline();
    const response = await gateway.handleRequest({ ...signedPush('acc-1'), context: {} });
    assert.equal(response.status, 202);
    assert.equal(response.body.status, 'ACKNOWLEDGED');
    const event = await stores.inbox.get(response.body.eventId);
    assert.equal(event.verificationStatus, 'VERIFIED');
    assert.equal(event.status, 'ACKNOWLEDGED');
    const tasks = await queue.list();
    assert.equal(tasks.length, 1);
    const task = tasks[0];
    assert.equal(task.agentId, 'radarforge_engineering_orchestrator', 'repository events route to engineering');
    assert.equal(task.eventId, response.body.eventId);
    assert.ok(task.input.resolution.skillIds.length > 0, 'assigned skills must be retrieved from the resolution');
    // Consume through the EXISTING worker.
    const worker = createWorker({ queue, workerId: 'acc-worker', executors: { 'agent.plan': successfulExecutor() } });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'completed');
    assert.equal(report.modelInvoked, false, 'honest: deterministic plan, no model invoked');
    const done = await queue.get(task.id);
    assert.equal(done.status, 'COMPLETED');
    assert.ok(done.verification.passed);
    // Audit trail intact.
    assert.equal((await stores.audit.verify()).intact, true);
    // Control Centre reports actual status.
    const webhookView = controlCentre.webhookMonitor({ events: await stores.inbox.list() });
    assert.equal(webhookView.byStatus.ACKNOWLEDGED, 1);
    const queueView = controlCentre.agentQueueView({ summary: await queue.summary() });
    assert.equal(queueView.completed, 1);
    // Replay: same delivery → duplicate, no second task.
    const replay = await gateway.handleRequest({ ...signedPush('acc-1'), context: {} });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.duplicate, true);
    assert.equal((await queue.list()).length, 1, 'replay must not create a duplicate task');
  });

  await checkAsync('A2: temporary provider outage → bounded retry → eventual completion', async () => {
    let time = new Date('2026-12-18T20:00:00.000Z');
    const shim = createSqliteD1();
    for (const migration of MIGRATIONS) shim.db.exec(migration);
    const queue = createD1TaskQueue(shim, { now: () => time, random: () => 0.5 });
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'outage scenario' },
    });
    let attempt = 0;
    const flakyExecutor = async (task) => {
      attempt += 1;
      if (attempt === 1) {
        throw Object.assign(new Error('provider outage: service unavailable'), { code: 'PROVIDER_OUTAGE' });
      }
      return successfulExecutor()(task);
    };
    const worker = createWorker({ queue, workerId: 'acc-retry', now: () => time, executors: { 'agent.plan': flakyExecutor } });
    const first = await worker.runOnce();
    assert.equal(first.outcome, 'retry_scheduled');
    let task = await queue.get(submitted.task.id);
    assert.equal(task.status, 'RETRYABLE');
    assert.equal(task.lastError.class, 'PROVIDER_OUTAGE');
    assert.ok(task.nextRetryAt, 'retry must be scheduled with backoff');
    // Time passes beyond the backoff; the retry becomes due and succeeds.
    time = new Date(time.getTime() + 60000);
    const second = await worker.runOnce();
    assert.equal(second.outcome, 'completed');
    task = await queue.get(submitted.task.id);
    assert.equal(task.status, 'COMPLETED');
    assert.equal(task.attempts, 2);
    assert.equal(attempt, 2);
  });

  await checkAsync('A3: permanent authentication failure → immediate dead letter, never retried', async () => {
    const { queue } = freshPipeline();
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'auth failure scenario' },
    });
    const authExecutor = async () => {
      throw Object.assign(new Error('invalid credentials'), { code: 'AUTHENTICATION' });
    };
    const worker = createWorker({ queue, workerId: 'acc-auth', executors: { 'agent.plan': authExecutor } });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'failed');
    const task = await queue.get(submitted.task.id);
    assert.equal(task.status, 'DEAD_LETTER');
    assert.equal(task.attempts, 1, 'permanent failure must not be retried');
    assert.equal(task.lastError.class, 'AUTHENTICATION');
    assert.equal((await queue.deadLetters()).length, 1);
    // No due task remains for another worker.
    const second = createWorker({ queue, workerId: 'acc-auth-2', executors: { 'agent.plan': successfulExecutor() } });
    const idle = await second.runOnce();
    assert.equal(idle.ran, false);
  });

  await checkAsync('A4: worker interruption → lease recovery → another worker resumes and completes', async () => {
    let time = new Date('2026-12-18T20:00:00.000Z');
    const shim = createSqliteD1();
    for (const migration of MIGRATIONS) shim.db.exec(migration);
    const queue = createD1TaskQueue(shim, { now: () => time });
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'interruption scenario' },
    });
    // Worker A claims and is interrupted (no completion, lease expires).
    const workerA = createWorker({ queue, workerId: 'worker-A', now: () => time, executors: { 'agent.plan': successfulExecutor() } });
    const claim = await queue.claimNext({ workerId: 'worker-A', leaseMs: 1000 });
    assert.equal(claim.id, submitted.task.id);
    assert.equal(claim.status, 'RUNNING');
    void workerA;
    // Time passes; scheduler recovery returns the task to RETRYABLE.
    time = new Date(time.getTime() + 5000);
    const recovered = await queue.recoverExpiredLeases();
    assert.deepEqual(recovered, [submitted.task.id]);
    // Worker B resumes from the recovered task and completes.
    const workerB = createWorker({ queue, workerId: 'worker-B', now: () => time, executors: { 'agent.plan': successfulExecutor() } });
    const report = await workerB.runOnce();
    assert.equal(report.outcome, 'completed');
    const done = await queue.get(submitted.task.id);
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.attempts, 2, 'resumed task records both attempts');
  });

  await checkAsync('A5: unauthorized consequential action is blocked; durable-execution surface stays closed', async () => {
    const { operations } = freshPipeline();
    // Default-deny: no authorizer approval for an intruder.
    await assert.rejects(
      () => operations.controls.emergencyStop({ actorId: 'intruder', authorization: 'forged' }),
      /authorization required/,
    );
    assert.equal(await operations.controls.isProcessingPaused(), false, 'unauthorized stop must not apply');
    // The durable-execution governed surface remains disabled and closed
    // (static guard assertions; its runtime behaviour is covered by the
    // wrangler-based local D1 test suite).
    const wrangler = readFileSync(new URL('../apps/mcp-server/wrangler.toml', import.meta.url), 'utf8');
    assert.match(wrangler, /DURABLE_EXECUTION_ENABLED = "false"/);
    const durableEntry = readFileSync(new URL('../apps/mcp-server/src/runtime/durable-execution/worker-entry.ts', import.meta.url), 'utf8');
    assert.match(durableEntry, /execution_surface_unavailable/, 'non-health routes must remain closed');
  });

  await checkAsync('A6: emergency stop pauses consequential execution; read-only monitoring continues', async () => {
    const { shim, queue, operations } = freshPipeline();
    await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'stop scenario' },
    });
    await operations.controls.emergencyStop({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await operations.controls.isProcessingPaused(), true);
    // Adapter-level enforcement: ANY consumer through the D1 queue cannot
    // claim a task while the emergency stop is active.
    const worker = createWorker({ queue, workerId: 'acc-stop', executors: { 'agent.plan': successfulExecutor() } });
    const pausedReport = await worker.runOnce();
    assert.equal(pausedReport.ran, false, 'emergency stop must block task claims at the adapter');
    // The worker entry consumer honours the stop as well.
    const workerEntry = (await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts')).default;
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const taskId = shim.db.prepare('SELECT task_id FROM agent_tasks LIMIT 1').get().task_id;
    const retried = [];
    await workerEntry.queue({ messages: [{ id: 'msg-stop', body: { taskId }, retry: (options) => retried.push(options) }] }, env);
    assert.deepEqual(retried, [{ delaySeconds: 60 }]);
    const tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks[0].status, 'QUEUED', 'emergency stop must keep consequential execution paused');
    const health = await workerEntry.fetch(new Request('https://example.com/healthz'), env);
    assert.equal(health.status, 200, 'read-only monitoring stays available');
    // Resume: the same consumer can claim and complete the task.
    await operations.controls.resumeProcessing({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await operations.controls.isProcessingPaused(), false);
    const resumed = await worker.runOnce();
    assert.equal(resumed.outcome, 'completed');
  });

  console.log(`Event acceptance tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
