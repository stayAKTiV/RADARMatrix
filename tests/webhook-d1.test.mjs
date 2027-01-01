/**
 * D1 Event Gateway Tests (directive: event-driven automation, Phase B)
 *
 * Verifies the production persistence design locally without Cloudflare:
 *   1. The real 0002_event_gateway.sql migration applies to SQLite and its
 *      constraints/triggers hold (unique delivery IDs, append-only audit and
 *      task history).
 *   2. The D1 event-store adapters (inbox, idempotency, audit, delivery
 *      attempts) implement the file-store interfaces against a D1 binding.
 *   3. The D1 task-queue adapter mirrors task-queue.cjs semantics (leases,
 *      retries, dead letters, approval gates, lease recovery) by delegating
 *      to the pure agent-loop.cjs state machine.
 *   4. The EXISTING webhook gateway and worker.cjs runtime run unchanged
 *      against the D1 adapters: signed GitHub webhook → 202 → durable event
 *      + task → worker completes; replay creates no duplicate task.
 *   5. The actual Worker entry handlers (fetch / queue / scheduled) work
 *      against the D1 shim, including fail-closed behaviour.
 *
 * The D1 binding is shimmed over node:sqlite. This verifies the adapter
 * contract and SQL; it does NOT verify Cloudflare D1/Queues themselves.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
const loopEngine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');

const { createD1EventStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-event-store.ts');
const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
const { createD1Scheduler } = await import('../apps/mcp-server/src/runtime/webhooks/d1-scheduler.ts');
const workerEntry = (await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts')).default;

const SECRET = 'd1-github-webhook-test-secret';
const MIGRATION = readFileSync(new URL('../apps/mcp-server/migrations/0002_event_gateway.sql', import.meta.url), 'utf8');
const MIGRATION_OPERATIONS = readFileSync(new URL('../apps/mcp-server/migrations/0003_agent_operations.sql', import.meta.url), 'utf8');
const MIGRATION_RATE_LIMITS = readFileSync(new URL('../apps/mcp-server/migrations/0004_webhook_rate_limits.sql', import.meta.url), 'utf8');
const MIGRATION_CONTINUOUS_OPS = readFileSync(new URL('../apps/mcp-server/migrations/0006_operations.sql', import.meta.url), 'utf8');
const MIGRATION_ENVELOPE = readFileSync(new URL('../apps/mcp-server/migrations/0008_canonical_task_envelope.sql', import.meta.url), 'utf8');

/** Minimal D1Binding shim over an in-memory SQLite database. */
function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() {
        const result = db.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
      async all() {
        return { results: db.prepare(sql).all(...values), success: true };
      },
      async first(column) {
        const row = db.prepare(sql).get(...values);
        if (!row) return null;
        return column ? row[column] : row;
      },
    };
    return statement;
  }
  return {
    db,
    prepare,
    async batch() { throw new Error('batch not implemented in shim'); },
    async exec(sql) { db.exec(sql); },
  };
}

function signedGitHubRequest(payload, { secret = SECRET, deliveryId = 'd1-delivery-1', event = 'push' } = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return {
    provider: 'github',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': `sha256=${signature}`,
      'x-github-delivery': deliveryId,
      'x-github-event': event,
    },
    rawBody,
  };
}

const PUSH_PAYLOAD = {
  ref: 'refs/heads/main',
  repository: { full_name: 'stayAKTiV/RADARMatrix' },
  commits: [{ id: 'abc123', message: 'test commit' }],
};

function freshD1() {
  const shim = createSqliteD1();
  shim.db.exec(MIGRATION);
  shim.db.exec(MIGRATION_OPERATIONS);
  shim.db.exec(MIGRATION_RATE_LIMITS);
  shim.db.exec(MIGRATION_CONTINUOUS_OPS);
  shim.db.exec(MIGRATION_ENVELOPE);
  return shim;
}

/** Deterministic test executor for the existing worker runtime. */
function testExecutor() {
  return async (task) => ({
    output: { planId: `plan_${task.id}`, status: 'PLANNED', agentId: task.agentId },
    modelInvoked: false,
    execution: { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: 'test_deterministic_plan' },
    verification: { passed: true, checks: [{ check: 'test_executor', passed: true }], verifiedBy: 'test' },
  });
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- migration -------------------------------------------------------------
  await checkAsync('D1 migration: applies cleanly and creates all event-gateway tables', async () => {
    const shim = freshD1();
    const tables = shim.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const table of ['webhook_events', 'webhook_idempotency_keys', 'webhook_audit_events', 'agent_tasks', 'agent_task_events', 'webhook_delivery_attempts', 'agent_dead_letters', 'agent_schedules']) {
      assert.ok(tables.includes(table), `missing table ${table}`);
    }
  });
  await checkAsync('D1 migration: webhook audit and task history are append-only (triggers)', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    await store.audit.record({ eventType: 'webhook.received', provider: 'github', outcome: 'accepted' });
    assert.throws(() => shim.db.prepare("UPDATE webhook_audit_events SET outcome = 'tampered'").run(), /append-only/);
    assert.throws(() => shim.db.prepare('DELETE FROM webhook_audit_events').run(), /append-only/);
  });
  await checkAsync('D1 migration: unique (provider, delivery_id) rejects duplicate deliveries', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    const event = {
      eventId: 'evt_1', sourceProvider: 'github', deliveryId: 'dup-1', eventType: 'push', category: 'repository',
      correlationId: 'c1', idempotencyKey: 'github:dup-1', priority: 'P2', occurredAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(), verificationStatus: 'VERIFIED', processingStatus: 'RECEIVED',
      payloadReference: { sha256: 'a'.repeat(64), bytes: 10, storage: 'protected' },
    };
    await store.inbox.record(event);
    await assert.rejects(() => store.inbox.record({ ...event, eventId: 'evt_2', idempotencyKey: 'github:dup-2' }), /already recorded|UNIQUE/);
  });

  // --- event store -------------------------------------------------------------
  await checkAsync('D1 event store: inbox lifecycle, status history, REVIEW queue and summary', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    const event = {
      eventId: 'evt_lc', sourceProvider: 'github', deliveryId: 'lc-1', eventType: 'push', category: 'repository',
      correlationId: 'c1', idempotencyKey: 'github:lc-1', priority: 'P2', occurredAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(), verificationStatus: 'VERIFIED', processingStatus: 'RECEIVED',
      payloadReference: { sha256: 'b'.repeat(64), bytes: 10, storage: 'protected' },
      payloadSummary: { repository: 'stayAKTiV/RADARMatrix' },
    };
    await store.inbox.record(event);
    await store.inbox.advanceStatus('evt_lc', 'ENQUEUED', { note: 'task t1' });
    await store.inbox.advanceStatus('evt_lc', 'ACKNOWLEDGED');
    const fetched = await store.inbox.get('evt_lc');
    assert.equal(fetched.status, 'ACKNOWLEDGED');
    assert.equal(fetched.statusHistory.length, 3);
    assert.equal(fetched.payloadSummary.repository, 'stayAKTiV/RADARMatrix');
    assert.equal((await store.inbox.summary()).total, 1);
    await store.inbox.advanceStatus('evt_lc', 'REVIEW', { note: 'reopened for owner review' });
    assert.equal((await store.inbox.reviewQueue()).length, 1);
  });
  await checkAsync('D1 event store: idempotency claim dedups durably', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    const first = await store.idempotency.claim({ provider: 'github', deliveryId: 'k-1', idempotencyKey: 'github:k-1', eventId: 'evt_k1' });
    assert.equal(first.duplicate, false);
    const second = await store.idempotency.claim({ provider: 'github', deliveryId: 'k-1', idempotencyKey: 'github:k-1', eventId: 'evt_k2' });
    assert.equal(second.duplicate, true);
    assert.equal(second.eventId, 'evt_k1');
    assert.equal((await store.idempotency.summary()).trackedKeys, 1);
  });
  await checkAsync('D1 event store: hash-chained audit verifies intact', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    await store.audit.record({ eventType: 'webhook.received', provider: 'github', outcome: 'accepted' });
    await store.audit.record({ eventType: 'webhook.verified', provider: 'github', eventId: 'evt_a1', outcome: 'verified' });
    const verification = await store.audit.verify();
    assert.equal(verification.intact, true);
    assert.equal(verification.records, 2);
    const records = await store.audit.list();
    assert.ok(!JSON.stringify(records).includes(SECRET), 'audit must never contain secrets');
  });
  await checkAsync('D1 event store: delivery attempts recorded per event', async () => {
    const shim = freshD1();
    const store = createD1EventStore(shim, {});
    const event = {
      eventId: 'evt_da', sourceProvider: 'github', deliveryId: 'da-1', eventType: 'push', category: 'repository',
      correlationId: 'c1', idempotencyKey: 'github:da-1', priority: 'P2', occurredAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(), verificationStatus: 'VERIFIED', processingStatus: 'RECEIVED',
      payloadReference: { sha256: 'c'.repeat(64), bytes: 10, storage: 'protected' },
    };
    await store.inbox.record(event);
    await store.deliveryAttempts.record({ eventId: 'evt_da', taskId: 'task_1', kind: 'dispatch', status: 'ENQUEUED' });
    assert.equal((await store.deliveryAttempts.list({ eventId: 'evt_da' })).length, 1);
  });

  // --- task queue ----------------------------------------------------------------
  await checkAsync('D1 task queue: enqueue via existing engine, claim with lease, complete', async () => {
    const shim = freshD1();
    const queue = createD1TaskQueue(shim, {});
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'test task', assignment: 'test task' },
      eventId: null,
    });
    assert.ok(submitted.task.id);
    assert.equal(submitted.task.agentId, 'radarforge_engineering_orchestrator');
    const claimed = await queue.claimNext({ workerId: 'worker-D1' });
    assert.equal(claimed.id, submitted.task.id);
    assert.equal(claimed.status, 'RUNNING');
    assert.equal(claimed.lease.workerId, 'worker-D1');
    assert.equal(claimed.attempts, 1);
    const completed = await queue.complete(claimed.id, { workerId: 'worker-D1', result: { planId: 'p1' }, verification: { passed: true } });
    assert.equal(completed.status, 'COMPLETED');
    assert.equal((await queue.summary()).byStatus.COMPLETED, 1);
    const history = shim.db.prepare('SELECT * FROM agent_task_events WHERE task_id = ? ORDER BY sequence').all(claimed.id);
    assert.ok(history.length >= 3, 'task history must be append-only recorded');
  });
  await checkAsync('D1 task queue: transient failure retries, permanent failure dead-letters', async () => {
    const shim = freshD1();
    const queue = createD1TaskQueue(shim, { random: () => 0.5 });
    const transient = await loopEngine.submitTaskAsync(queue, { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 't' } });
    await queue.claimNext({ workerId: 'w1' });
    const retried = await queue.fail(transient.task.id, { workerId: 'w1', error: Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' }) });
    assert.equal(retried.status, 'RETRYABLE');
    assert.ok(retried.nextRetryAt);
    const permanent = await loopEngine.submitTaskAsync(queue, { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 't2' } });
    await queue.claimNext({ workerId: 'w1' });
    // claimNext picks the lowest created_at due task; fail whichever is RUNNING
    const running = (await queue.list({ status: 'RUNNING' }))[0];
    const failed = await queue.fail(running.id, { workerId: 'w1', error: Object.assign(new Error('bad input'), { code: 'INVALID_INPUT' }) });
    assert.equal(failed.status, 'DEAD_LETTER');
    assert.equal((await queue.deadLetters()).length, 1);
    assert.ok(permanent.task.id);
  });
  await checkAsync('D1 task queue: expired lease recovery returns task to RETRYABLE', async () => {
    let time = new Date('2026-12-18T20:00:00.000Z');
    const shim = freshD1();
    const queue = createD1TaskQueue(shim, { now: () => time });
    const submitted = await loopEngine.submitTaskAsync(queue, { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 't' } });
    await queue.claimNext({ workerId: 'w-lease', leaseMs: 1000 });
    time = new Date(time.getTime() + 5000);
    const recovered = await queue.recoverExpiredLeases();
    assert.deepEqual(recovered, [submitted.task.id]);
    const task = await queue.get(submitted.task.id);
    assert.equal(task.status, 'RETRYABLE');
    assert.equal(task.lease, null);
  });
  await checkAsync('D1 task queue: approval gate — APPROVE completes, REJECT cancels', async () => {
    const shim = freshD1();
    const queue = createD1TaskQueue(shim, {});
    const highImpact = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'high impact' }, requiresApproval: true,
    });
    await queue.claimNext({ workerId: 'w-ap' });
    const waiting = await queue.requestApproval(highImpact.task.id, { reason: 'founder gate', result: { planId: 'p' } });
    assert.equal(waiting.status, 'APPROVAL_WAITING');
    const approved = await queue.resolveApproval(highImpact.task.id, { decision: 'APPROVE', approverId: 'founder' });
    assert.equal(approved.status, 'COMPLETED');
    assert.equal(approved.approval.decision, 'APPROVE');
    const second = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
      input: { request: 'high impact 2' }, requiresApproval: true,
    });
    await queue.claimNext({ workerId: 'w-ap' });
    await queue.requestApproval(second.task.id, { reason: 'founder gate' });
    const rejected = await queue.resolveApproval(second.task.id, { decision: 'REJECT', approverId: 'founder' });
    assert.equal(rejected.status, 'CANCELLED');
  });

  // --- full pipeline: existing gateway + worker on D1 adapters ----------------------
  await checkAsync('D1 E2E: signed GitHub webhook → 202 → durable event + task → existing worker completes', async () => {
    const shim = freshD1();
    const stores = createD1EventStore(shim, {});
    const queue = createD1TaskQueue(shim, {});
    const gateway = createWebhookGateway({
      inbox: stores.inbox,
      idempotency: stores.idempotency,
      audit: stores.audit,
      taskQueue: queue,
      providerConfigs: { github: { secret: SECRET } },
    });
    const response = await gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD), context: {} });
    assert.equal(response.status, 202);
    assert.equal(response.body.status, 'ACKNOWLEDGED');
    const event = await stores.inbox.get(response.body.eventId);
    assert.equal(event.status, 'ACKNOWLEDGED');
    const tasks = await queue.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].eventId, response.body.eventId, 'task must link to its source event');
    assert.equal(tasks[0].agentId, 'radarforge_engineering_orchestrator');
    // Replay: duplicate delivery, no second task.
    const replay = await gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'd1-delivery-1' }), context: {} });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.duplicate, true);
    assert.equal((await queue.list()).length, 1);
    // Invalid signature: rejected, nothing recorded.
    const invalid = await gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { secret: 'wrong', deliveryId: 'd1-delivery-2' }), context: {} });
    assert.equal(invalid.status, 401);
    assert.equal((await queue.list()).length, 1);
    // The EXISTING worker runtime executes against the D1 queue adapter.
    const worker = createWorker({ queue, workerId: 'worker-e2e', executors: { 'agent.plan': testExecutor() } });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'completed');
    assert.equal(report.modelInvoked, false);
    const done = await queue.get(tasks[0].id);
    assert.equal(done.status, 'COMPLETED');
    assert.ok(done.verification.passed);
    assert.equal((await stores.audit.verify()).intact, true);
  });
  await checkAsync('D1 E2E: unroutable event lands in REVIEW with no task', async () => {
    const shim = freshD1();
    const stores = createD1EventStore(shim, {});
    const queue = createD1TaskQueue(shim, {});
    const gateway = createWebhookGateway({
      inbox: stores.inbox,
      idempotency: stores.idempotency,
      audit: stores.audit,
      taskQueue: queue,
      providerConfigs: { github: { secret: SECRET }, generic: { secret: SECRET } },
      now: () => new Date(),
    });
    const payload = { text: 'hello from a fan' };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
    const response = await gateway.handleRequest({
      provider: 'generic', method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': `sha256=${signature}`,
        'x-event-id': 'social-d1-1', 'x-event-type': 'social.mention',
      },
      rawBody, context: {},
    });
    assert.equal(response.status, 202);
    assert.equal(response.body.status, 'REVIEW');
    assert.equal((await queue.list()).length, 0);
    assert.equal((await stores.inbox.reviewQueue()).length, 1);
  });

  // --- actual Worker entry handlers ---------------------------------------------------
  await checkAsync('Worker entry: /healthz and fail-closed ingress when disabled', async () => {
    const shim = freshD1();
    const health = await workerEntry.fetch(new Request('https://example.com/healthz'), { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'false' });
    assert.equal(health.status, 200);
    assert.equal((await health.json()).eventGateway, 'disabled');
    const blocked = await workerEntry.fetch(
      new Request('https://example.com/webhooks/github', { method: 'POST', headers: { 'content-type': 'application/json' }, body: PUSH_PAYLOAD && JSON.stringify(PUSH_PAYLOAD) }),
      { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'false', GITHUB_WEBHOOK_SECRET: SECRET },
    );
    assert.equal(blocked.status, 503);
    assert.equal((await blocked.json()).error.code, 'GATEWAY_DISABLED');
  });
  await checkAsync('Worker entry: signed webhook ingress persists to D1 when enabled', async () => {
    const shim = freshD1();
    const sent = [];
    const env = {
      EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET,
      EVENT_QUEUE: { async send(body, options) { sent.push({ body, options }); } },
    };
    const rawBody = Buffer.from(JSON.stringify(PUSH_PAYLOAD));
    const signature = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
    const response = await workerEntry.fetch(new Request('https://example.com/webhooks/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${signature}`,
        'x-github-delivery': 'entry-delivery-1',
        'x-github-event': 'push',
      },
      body: rawBody,
    }), env);
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.status, 'ACKNOWLEDGED');
    const events = shim.db.prepare('SELECT * FROM webhook_events').all();
    assert.equal(events.length, 1);
    const tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.taskId, tasks[0].task_id);
    assert.equal(sent[0].body.eventId, body.eventId);
    assert.equal(sent[0].options.contentType, 'json');
  });
  await checkAsync('Worker entry: queue send failure is retryable and duplicate webhook re-signals the same D1 task', async () => {
    const shim = freshD1();
    let failSend = true;
    const sent = [];
    const env = {
      EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET,
      EVENT_QUEUE: { async send(body) { if (failSend) throw new Error('transport unavailable'); sent.push(body); } },
    };
    const rawBody = Buffer.from(JSON.stringify(PUSH_PAYLOAD));
    const signature = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
    const makeRequest = () => new Request('https://example.com/webhooks/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}`,
        'x-github-delivery': 'entry-retry-delivery', 'x-github-event': 'push',
      },
      body: rawBody,
    });
    const failedSignal = await workerEntry.fetch(makeRequest(), env);
    assert.equal(failedSignal.status, 503);
    assert.equal((await failedSignal.json()).error.code, 'QUEUE_DISPATCH_UNAVAILABLE');
    const durableTask = shim.db.prepare('SELECT task_id FROM agent_tasks').get();
    assert.ok(durableTask.task_id, 'D1 remains authoritative despite queue transport failure');
    failSend = false;
    const retry = await workerEntry.fetch(makeRequest(), env);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).duplicate, true);
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS count FROM agent_tasks').get().count, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].taskId, durableTask.task_id);
  });
  await checkAsync('Worker entry: scheduled handler recovers leases, dispatches due schedules, fails honestly without executors', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const scheduler = createD1Scheduler(shim, {});
    await scheduler.createSchedule({
      name: 'nightly research', expression: 'every day (description only)',
      payload: { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix' },
      nextRunAt: new Date(Date.now() - 1000).toISOString(),
    });
    await workerEntry.scheduled({}, env);
    const schedules = await scheduler.listSchedules();
    assert.equal(schedules[0].lastOutcome, 'TASK_ENQUEUED');
    const tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks.length, 1);
    // No executor is wired by default: the task dead-letters honestly.
    assert.equal(tasks[0].status, 'DEAD_LETTER');
    const deadLetters = shim.db.prepare('SELECT * FROM agent_dead_letters').all();
    assert.equal(deadLetters.length, 1);
  });
  await checkAsync('Worker entry: queue consumer processes due tasks through existing worker', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const queue = createD1TaskQueue(shim, {});
    const submitted = await loopEngine.submitTaskAsync(queue, { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 'q' } });
    await workerEntry.queue({ messages: [{ id: 'msg-1', body: { eventId: 'evt_q', taskId: submitted.task.id } }] }, env);
    const tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks[0].status, 'DEAD_LETTER', 'unwired executor must dead-letter honestly');
  });
  await checkAsync('Worker entry: emergency stop retries queue triggers without claiming or completing tasks', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const queue = createD1TaskQueue(shim, {});
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 'paused' },
    });
    shim.db.prepare('INSERT INTO system_controls (control_key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)')
      .run('processing', JSON.stringify({ paused: true, reason: 'emergency_stop' }), new Date().toISOString(), 'test');
    const retried = [];
    await workerEntry.queue({ messages: [{ id: 'msg-paused', body: { taskId: submitted.task.id }, retry: (options) => retried.push(options) }] }, env);
    assert.deepEqual(retried, [{ delaySeconds: 60 }]);
    assert.equal((await queue.get(submitted.task.id)).status, 'QUEUED');
  });

  await checkAsync('Worker entry: unwired-executor failure classification is deterministic even for ids containing error-code digits', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const queue = createD1TaskQueue(shim, {});
    // Regression: error classification scans messages; random task ids can
    // contain digit sequences (503/500/401/429) that resemble error codes.
    // Such ids must never flip a PERMANENT failure into a retry.
    for (const id of ['task_503_regression', 'task_500_regression', 'task_401_regression', 'task_429_regression']) {
      await queue.enqueue({ id, kind: 'agent.plan', agentId: 'radarforge_engineering_orchestrator', input: { request: 'x' }, priority: 'P2' });
    }
    await workerEntry.queue({ messages: [{ id: 'msg-digits', body: { taskId: 'task_503_regression' } }] }, env);
    const tasks = shim.db.prepare('SELECT * FROM agent_tasks ORDER BY task_id').all();
    assert.equal(tasks.length, 4);
    for (const task of tasks) {
      assert.equal(task.status, 'DEAD_LETTER', `${task.task_id} must dead-letter permanently, never retry`);
      assert.equal(JSON.parse(task.last_error_json).class, 'PERMANENT');
    }
  });

  await checkAsync('Worker entry: shared D1 rate limiter enforces the limit across isolates', async () => {
    const shim = freshD1();
    const { createD1RateLimiter } = await import('../apps/mcp-server/src/runtime/webhooks/d1-event-store.ts');
    const limiter = createD1RateLimiter(shim);
    const first = await limiter.consume({ key: 'github:test', windowMs: 60000, maxRequests: 2, nowMs: 1000 });
    const second = await limiter.consume({ key: 'github:test', windowMs: 60000, maxRequests: 2, nowMs: 1000 });
    const third = await limiter.consume({ key: 'github:test', windowMs: 60000, maxRequests: 2, nowMs: 1000 });
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, true);
    assert.equal(third.allowed, false, 'third request in the same window must be limited');
    const nextWindow = await limiter.consume({ key: 'github:test', windowMs: 60000, maxRequests: 2, nowMs: 61000 });
    assert.equal(nextWindow.allowed, true, 'a new window resets the counter');
  });

  await checkAsync('Worker entry: disabled gateway retries queue messages instead of acknowledging them', async () => {
    const shim = freshD1();
    const retried = [];
    await workerEntry.queue({ messages: [{ id: 'msg-disabled', body: { taskId: 'task_x' }, retry: (o) => retried.push(o) }] }, { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'false' });
    assert.deepEqual(retried, [{ delaySeconds: 300 }]);
  });

  await checkAsync('Worker entry: oversized request is rejected before buffering (413)', async () => {
    const shim = freshD1();
    const big = 'x'.repeat(300 * 1024);
    const response = await workerEntry.fetch(new Request('https://example.com/webhooks/github', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: big,
    }), { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, 'PAYLOAD_TOO_LARGE');
  });

  console.log(`D1 event gateway tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
