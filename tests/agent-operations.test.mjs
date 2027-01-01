/**
 * Agent Operations Tests (directive: event-driven automation, Phase D)
 *
 * Verifies:
 *   - operational heartbeats with the controlled mode vocabulary and ACTUAL
 *     state reporting (file-backed and D1 adapters)
 *   - system monitoring with configurable thresholds and honest alerts
 *   - founder controls: default-deny authorization, audit, emergency stop
 *     semantics (consequential execution paused, read-only monitoring live)
 *   - Control Centre operational views (honest when data is unavailable)
 *   - gateway + worker entry integration with founder controls
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { deriveOperationalMode, createHeartbeatRegistry } = require('../apps/mcp-server/src/runtime/agent-heartbeat.cjs');
const { evaluateSystemHealth, DEFAULT_THRESHOLDS } = require('../apps/mcp-server/src/runtime/system-monitor.cjs');
const { createFounderControls } = require('../apps/mcp-server/src/runtime/founder-controls.cjs');
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
const { createD1OperationsStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-operations.ts');
const loopEngine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');
const workerEntry = (await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts')).default;

const SECRET = 'ops-github-webhook-test-secret';
const MIGRATION_0002 = readFileSync(new URL('../apps/mcp-server/migrations/0002_event_gateway.sql', import.meta.url), 'utf8');
const MIGRATION_0003 = readFileSync(new URL('../apps/mcp-server/migrations/0003_agent_operations.sql', import.meta.url), 'utf8');
const MIGRATION_0008 = readFileSync(new URL('../apps/mcp-server/migrations/0008_canonical_task_envelope.sql', import.meta.url), 'utf8');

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

function freshD1() {
  const shim = createSqliteD1();
  shim.db.exec(MIGRATION_0002);
  shim.db.exec(MIGRATION_0003);
  shim.db.exec(MIGRATION_0008);
  return shim;
}

function signedPush(deliveryId = 'ops-delivery-1') {
  const payload = { ref: 'refs/heads/main', repository: { full_name: 'stayAKTiV/RADARMatrix' }, commits: [{ id: 'abc', message: 'c' }] };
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

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const dir = mkdtempSync(join(tmpdir(), 'agent-ops-'));

  // --- operational modes + heartbeats -------------------------------------------
  check('deriveOperationalMode maps actual conditions to the controlled vocabulary', () => {
    assert.equal(deriveOperationalMode({ enabled: false }), 'DISABLED');
    assert.equal(deriveOperationalMode({ failed: true }), 'FAILED');
    assert.equal(deriveOperationalMode({ degraded: true }), 'DEGRADED');
    assert.equal(deriveOperationalMode({ waitingApproval: true }), 'WAITING_APPROVAL');
    assert.equal(deriveOperationalMode({ busy: true }), 'BUSY');
    assert.equal(deriveOperationalMode({ monitoring: true }), 'MONITORING');
    assert.equal(deriveOperationalMode({}), 'IDLE');
    assert.equal(deriveOperationalMode({ enabled: false, failed: true }), 'DISABLED', 'disabled wins over failed');
  });
  check('file heartbeat registry records actual state and validates vocabulary', () => {
    const registry = createHeartbeatRegistry({ filePath: join(dir, 'heartbeats.json') });
    const heartbeat = registry.record('agent-A', { operationalMode: 'BUSY', healthStatus: 'HEALTHY', currentTaskId: 'task_1', queueBacklog: 3, failureCount: 1, integrations: ['github'] });
    assert.equal(heartbeat.operationalMode, 'BUSY');
    assert.equal(registry.get('agent-A').currentTaskId, 'task_1');
    registry.record('agent-B', { operationalMode: 'IDLE', healthStatus: 'HEALTHY' });
    const summary = registry.summary();
    assert.equal(summary.total, 2);
    assert.equal(summary.byMode.BUSY, 1);
    assert.throws(() => registry.record('agent-C', { operationalMode: 'HYPER' }), /Unknown operational mode/);
    assert.throws(() => registry.record('agent-C', { operationalMode: 'IDLE', healthStatus: 'FINE' }), /Unknown health status/);
  });

  // --- system monitor --------------------------------------------------------------
  check('system monitor: healthy metrics report OK', () => {
    const health = evaluateSystemHealth({
      queue: { total: 2, byStatus: { QUEUED: 2 } },
      authenticationFailures: 0,
      processingLatencyMs: 100,
      taskSuccessRate: 1,
      heartbeats: [{ agentId: 'a', failureCount: 0, lastHeartbeatAt: new Date().toISOString(), operationalMode: 'READY', healthStatus: 'HEALTHY' }],
    });
    assert.equal(health.status, 'OK');
    assert.equal(health.alerts.length, 0);
  });
  check('system monitor: threshold crossings produce honest severity alerts', () => {
    const health = evaluateSystemHealth({
      queue: { total: 500, byStatus: { QUEUED: 495, DEAD_LETTER: 9 } },
      authenticationFailures: 50,
      processingLatencyMs: 60000,
      taskSuccessRate: 0.5,
      heartbeats: [
        { agentId: 'a', failureCount: 9, lastHeartbeatAt: new Date(Date.now() - 3600000).toISOString(), operationalMode: 'FAILED', healthStatus: 'UNHEALTHY' },
      ],
    }, { now: () => new Date() });
    assert.equal(health.status, 'CRITICAL');
    const categories = health.alerts.map((a) => a.category);
    for (const expected of ['queue_depth', 'dead_letters', 'authentication_failures', 'processing_latency', 'task_success_rate', 'agent_failures', 'heartbeat_stale', 'agent_unhealthy']) {
      assert.ok(categories.includes(expected), `missing alert: ${expected}`);
    }
    assert.ok(health.alerts.some((a) => a.severity === 'CRITICAL'));
  });
  check('system monitor: missing metrics are UNKNOWN, never assumed healthy; thresholds configurable', () => {
    const health = evaluateSystemHealth({}, {});
    assert.equal(health.status, 'UNKNOWN');
    assert.ok(health.unknownMetrics.includes('queueDepth'));
    const custom = evaluateSystemHealth({ queue: { total: 10, byStatus: {} } }, { thresholds: { maxQueueDepth: 5 } });
    assert.ok(custom.alerts.some((a) => a.category === 'queue_depth' && a.threshold === 5));
    assert.equal(DEFAULT_THRESHOLDS.maxQueueDepth, 100);
  });

  // --- founder controls (file-backed) ----------------------------------------------
  await checkAsync('founder controls: default deny without authorizer, audited', async () => {
    const auditEntries = [];
    const controls = createFounderControls({ filePath: join(dir, 'controls.json'), audit: { record: (e) => auditEntries.push(e) } });
    await assert.rejects(() => controls.emergencyStop({ actorId: 'founder', authorization: 'anything' }), /authorization required/);
    assert.equal(await controls.isProcessingPaused(), false);
    assert.ok(auditEntries.some((e) => e.eventType === 'founder_control.denied'));
  });
  await checkAsync('founder controls: authorized emergency stop pauses processing; resume clears; all audited', async () => {
    const auditEntries = [];
    const controls = createFounderControls({
      filePath: join(dir, 'controls2.json'),
      audit: { record: (e) => auditEntries.push(e) },
      authorizer: async ({ actorId }) => actorId === 'founder',
    });
    await controls.emergencyStop({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await controls.isProcessingPaused(), true);
    await assert.rejects(() => controls.emergencyStop({ actorId: 'intruder', authorization: 'x' }), /authorization required/);
    await controls.resumeProcessing({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await controls.isProcessingPaused(), false);
    await controls.setProviderPaused('github', true, { actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await controls.isProviderPaused('github'), true);
    await controls.setSourceDisabled('source-x', true, { actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await controls.isSourceDisabled('source-x'), true);
    await controls.requestReplay('evt_1', { actorId: 'founder', authorization: 'owner-session' });
    const listed = await controls.list();
    assert.ok(listed.some((c) => c.key === 'replay:evt_1'));
    assert.ok(auditEntries.some((e) => e.eventType === 'founder_control.emergency_stop' && e.outcome === 'applied'));
    assert.ok(auditEntries.some((e) => e.eventType === 'founder_control.replay_requested'));
  });

  // --- D1 operations ------------------------------------------------------------------
  await checkAsync('D1 operations: heartbeats, controls and alerts persist with constraints', async () => {
    const shim = freshD1();
    const auditEntries = [];
    const operations = createD1OperationsStore(shim, {
      audit: { record: (e) => auditEntries.push(e) },
      authorizer: async ({ actorId }) => actorId === 'founder',
    });
    await operations.heartbeats.record('agent-D1', { operationalMode: 'READY', healthStatus: 'HEALTHY', queueBacklog: 2 });
    assert.equal((await operations.heartbeats.get('agent-D1')).operationalMode, 'READY');
    assert.equal((await operations.heartbeats.summary()).total, 1);
    await assert.rejects(() => operations.heartbeats.record('agent-X', { operationalMode: 'NOPE' }), /Unknown operational mode/);
    // Default deny for a non-founder.
    await assert.rejects(() => operations.controls.emergencyStop({ actorId: 'intruder', authorization: 'x' }), /authorization required/);
    await operations.controls.emergencyStop({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await operations.controls.isProcessingPaused(), true);
    // Shared durable state: a second store instance sees the same pause.
    const second = createD1OperationsStore(shim, {});
    assert.equal(await second.controls.isProcessingPaused(), true);
    await operations.controls.resumeProcessing({ actorId: 'founder', authorization: 'owner-session' });
    assert.equal(await second.controls.isProcessingPaused(), false);
    // Alerts append-only.
    await operations.alerts.record({ severity: 'CRITICAL', category: 'dead_letters', message: 'test alert', metrics: { deadLetters: 9 }, threshold: { maxDeadLetters: 5 } });
    assert.equal((await operations.alerts.list()).length, 1);
    assert.throws(() => shim.db.prepare("UPDATE system_alerts SET message = 'tampered'").run(), /append-only/);
    assert.ok(auditEntries.some((e) => e.eventType === 'founder_control.emergency_stop'));
  });

  // --- Control Centre views -------------------------------------------------------------
  check('Control Centre operational views report actual data or honest unavailability', () => {
    assert.equal(controlCentre.webhookMonitor({}).available, false);
    assert.equal(controlCentre.agentQueueView({}).available, false);
    assert.equal(controlCentre.workerMonitor({}).available, false);
    assert.equal(controlCentre.scheduleMonitor({}).available, false);
    assert.equal(controlCentre.ciMonitor({}).available, false);
    assert.equal(controlCentre.systemHealthView({}).available, false);
    assert.equal(controlCentre.founderControlsView({}).available, false);

    const webhook = controlCentre.webhookMonitor({
      events: [
        { eventId: 'e1', eventType: 'push', sourceProvider: 'github', status: 'ACKNOWLEDGED', verificationStatus: 'VERIFIED', receivedAt: '2026-01-01T00:00:00Z', statusHistory: [] },
        { eventId: 'e2', eventType: 'social.mention', sourceProvider: 'generic', status: 'REVIEW', verificationStatus: 'VERIFIED', receivedAt: '2026-01-01T00:01:00Z', statusHistory: [{ note: 'Unroutable' }] },
      ],
    });
    assert.equal(webhook.available, true);
    assert.equal(webhook.total, 2);
    assert.equal(webhook.byStatus.ACKNOWLEDGED, 1);
    assert.equal(webhook.reviewQueue.length, 1);
    assert.equal(webhook.reviewQueue[0].note, 'Unroutable');

    const queue = controlCentre.agentQueueView({ taskQueue: { summary: () => ({ total: 5, byStatus: { QUEUED: 2, RUNNING: 1, RETRYABLE: 1, APPROVAL_WAITING: 1 } }) } });
    assert.equal(queue.pending, 2);
    assert.equal(queue.running, 1);
    assert.equal(queue.retryable, 1);
    assert.equal(queue.awaitingApproval, 1);
    assert.equal(queue.deadLettered, 0);
    const asyncQueue = controlCentre.agentQueueView({ taskQueue: { summary: async () => ({ total: 1, byStatus: {} }) } });
    assert.equal(asyncQueue.available, false, 'async queues must require a preloaded summary');
    assert.equal(asyncQueue.reason, 'ASYNC_TASK_QUEUE_REQUIRES_PRELOADED_SUMMARY');

    const workers = controlCentre.workerMonitor({
      heartbeats: [
        { agentId: 'a', operationalMode: 'READY', healthStatus: 'HEALTHY', lastHeartbeatAt: new Date().toISOString(), failureCount: 0, queueBacklog: 0, integrations: [] },
        { agentId: 'b', operationalMode: 'FAILED', healthStatus: 'UNHEALTHY', lastHeartbeatAt: new Date(Date.now() - 7200000).toISOString(), failureCount: 4, queueBacklog: 0, integrations: [] },
      ],
    });
    assert.equal(workers.byMode.READY, 1);
    assert.equal(workers.byMode.FAILED, 1);
    assert.equal(workers.staleHeartbeats.length, 1);
    assert.equal(workers.staleHeartbeats[0].agentId, 'b');

    const schedules = controlCentre.scheduleMonitor({ schedules: [{ scheduleId: 's1', name: 'nightly', expression: 'daily', nextRunAt: '2026-01-02T00:00:00Z', enabled: true, lastRunAt: null, lastOutcome: null }] });
    assert.equal(schedules.enabled, 1);
    assert.equal(schedules.schedules[0].name, 'nightly');

    const health = controlCentre.systemHealthView({ health: { status: 'CRITICAL', alerts: [{ severity: 'CRITICAL', category: 'dead_letters' }], unknownMetrics: [], evaluatedAt: '2026-01-01T00:00:00Z' } });
    assert.equal(health.status, 'CRITICAL');
    assert.equal(health.alerts.length, 1);

    const controls = controlCentre.founderControlsView({ controls: [{ key: 'processing', value: { paused: true } }] });
    assert.equal(controls.available, true);
    assert.equal(controls.controls[0].value.paused, true);
  });

  // --- gateway + worker entry with founder controls ---------------------------------------
  await checkAsync('gateway: paused provider is refused (503); resumed provider accepts', async () => {
    const shim = freshD1();
    const { createD1EventStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-event-store.ts');
    const stores = createD1EventStore(shim, {});
    const queue = createD1TaskQueue(shim, {});
    const operations = createD1OperationsStore(shim, { authorizer: async ({ actorId }) => actorId === 'founder' });
    const gateway = createWebhookGateway({
      inbox: stores.inbox, idempotency: stores.idempotency, audit: stores.audit,
      taskQueue: queue, controls: operations.controls,
      providerConfigs: { github: { secret: SECRET } },
    });
    await operations.controls.setProviderPaused('github', true, { actorId: 'founder', authorization: 'owner-session' });
    const paused = await gateway.handleRequest({ ...signedPush(), context: {} });
    assert.equal(paused.status, 503);
    assert.equal(paused.body.error.code, 'PROVIDER_PAUSED');
    assert.equal((await queue.list()).length, 0, 'paused provider must not create tasks');
    await operations.controls.setProviderPaused('github', false, { actorId: 'founder', authorization: 'owner-session' });
    const accepted = await gateway.handleRequest({ ...signedPush('ops-delivery-2'), context: {} });
    assert.equal(accepted.status, 202);
    assert.equal((await queue.list()).length, 1);
  });
  await checkAsync('worker entry: emergency stop pauses consumption, monitoring stays live; resume restarts', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: SECRET };
    const queue = createD1TaskQueue(shim, {});
    const submitted = await loopEngine.submitTaskAsync(queue, { text: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix', input: { request: 'q' } });
    const operations = createD1OperationsStore(shim, { authorizer: async ({ actorId }) => actorId === 'founder' });
    await operations.controls.emergencyStop({ actorId: 'founder', authorization: 'owner-session' });
    // Read-only monitoring remains available during the stop.
    const health = await workerEntry.fetch(new Request('https://example.com/healthz'), env);
    assert.equal(health.status, 200);
    const retried = [];
    await workerEntry.queue({ messages: [{ id: 'msg-stop', body: { taskId: submitted.task.id }, retry: (options) => retried.push(options) }] }, env);
    assert.deepEqual(retried, [{ delaySeconds: 60 }]);
    let tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks[0].status, 'QUEUED', 'emergency stop must pause task consumption');
    const consumerHeartbeat = shim.db.prepare("SELECT * FROM agent_heartbeats WHERE agent_id = 'event-gateway-consumer'").get();
    assert.equal(consumerHeartbeat.operational_mode, 'WAITING_APPROVAL', 'monitoring reports the paused state honestly');
    await operations.controls.resumeProcessing({ actorId: 'founder', authorization: 'owner-session' });
    await workerEntry.queue({ messages: [{ id: 'msg-resume', body: { taskId: submitted.task.id } }] }, env);
    tasks = shim.db.prepare('SELECT * FROM agent_tasks').all();
    assert.equal(tasks[0].status, 'DEAD_LETTER', 'after resume the unwired executor dead-letters honestly');
  });

  rmSync(dir, { recursive: true, force: true });
  console.log(`Agent operations tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
