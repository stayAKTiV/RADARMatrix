/**
 * Analytics & Continuous Monitoring Tests (RADARMatrix 2, Phase 8)
 *
 * Validates:
 *  - analytics computed from real task execution history (never fabricated)
 *  - overview, priority, department and agent metrics
 *  - activity feed from execution logs
 *  - continuous monitoring emits real, idempotent founder notifications
 *  - the /api/admin/analytics and /api/admin/monitor endpoints
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createNotificationStore } = require('../apps/mcp-server/src/runtime/notifications.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
const engine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');
const { computeAnalytics, monitorOnce } = require('../apps/mcp-server/src/runtime/analytics.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

const TEXT = 'Research company market size and competitor analysis for a music brand';

function makeRequest(method, url) {
  const request = Readable.from([]);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'admin_123' };
  return request;
}
function makeResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body || ''; },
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

  const dir = mkdtempSync(join(tmpdir(), 'analytics-'));
  const queue = createTaskQueue({ filePath: join(dir, 'tasks.json'), random: () => 1 });
  const notifier = createNotificationStore({ filePath: join(dir, 'notifications.json') });

  check('analytics honestly reports unavailable without a queue', () => {
    const result = computeAnalytics({ taskQueue: null });
    assert.equal(result.available, false);
    assert.equal(result.reason, 'NO_TASK_QUEUE_CONFIGURED');
  });

  // Build real history: one completed task, one dead-letter task, one waiting.
  await checkAsync('build real task history through the loop', async () => {
    const worker = createWorker({ queue, workerId: 'worker-A' });
    engine.submitTask(queue, { text: TEXT, input: { question: TEXT }, departmentId: 'data-analytics' });
    await worker.runOnce(); // completes
    queue.enqueue({ kind: 'agent.plan', agentId: 'no_such_agent', input: {}, departmentId: 'data-analytics' });
    await worker.runOnce(); // dead-letter
    engine.submitTask(queue, { text: TEXT, input: { question: TEXT }, requiresApproval: true });
    await worker.runOnce(); // awaiting approval
  });

  const analytics = computeAnalytics({ taskQueue: queue });
  check('overview metrics reflect real task history', () => {
    assert.equal(analytics.available, true);
    assert.equal(analytics.overview.total, 3);
    assert.equal(analytics.overview.completed, 1);
    assert.equal(analytics.overview.deadLetter, 1);
    assert.equal(analytics.overview.awaitingApproval, 1);
    assert.equal(analytics.overview.completionRate, 0.5, '1 completed of 2 terminal tasks');
  });
  check('department and agent metrics are computed from real tasks', () => {
    assert.equal(analytics.byDepartment['data-analytics'].total, 2);
    assert.equal(analytics.byDepartment['data-analytics'].completed, 1);
    assert.equal(analytics.byDepartment['data-analytics'].failed, 1);
    assert.equal(analytics.byAgent.succubus_research_intelligence.completed, 1);
    assert.equal(analytics.byAgent.no_such_agent.failed, 1);
  });
  check('activity feed derives from real execution logs', () => {
    assert.ok(analytics.activity.length > 0);
    assert.ok(analytics.activity.some((a) => a.event === 'transition:COMPLETED'));
    assert.ok(analytics.activity.some((a) => a.event === 'transition:DEAD_LETTER'));
    assert.ok(analytics.activity.some((a) => a.event === 'transition:APPROVAL_WAITING'));
  });

  // --- continuous monitoring -----------------------------------------------------------
  await checkAsync('monitoring emits real notifications idempotently', async () => {
    const first = monitorOnce({ taskQueue: queue, notifier });
    assert.equal(first.available, true);
    const types = first.emitted.map((n) => n.type);
    assert.ok(types.includes('task_blocked'), 'dead-letter task must be notified');
    assert.ok(types.includes('approval_required'), 'approval-waiting task must be notified');
    assert.ok(first.emitted.every((n) => n.priority === 'P1'));

    const second = monitorOnce({ taskQueue: queue, notifier });
    assert.equal(second.emitted.length, 0, 'repeated passes must not spam the founder');
    const notes = notifier.listAll();
    assert.equal(notes.filter((n) => n.type === 'task_blocked').length, 1);
    assert.equal(notes.filter((n) => n.type === 'approval_required').length, 1);
  });
  check('monitoring honestly reports unavailable without dependencies', () => {
    assert.equal(monitorOnce({ taskQueue: null, notifier }).reason, 'NO_TASK_QUEUE_CONFIGURED');
    assert.equal(monitorOnce({ taskQueue: queue, notifier: null }).reason, 'NO_NOTIFIER_CONFIGURED');
  });

  // --- endpoints -------------------------------------------------------------------------
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, taskQueue: queue, notifier });
  await checkAsync('GET /api/admin/analytics returns computed metrics', async () => {
    const response = makeResponse();
    await handler(makeRequest('GET', '/api/admin/analytics'), response);
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.data.available, true);
    assert.equal(body.data.overview.total, 3);
  });
  await checkAsync('POST /api/admin/monitor runs a monitoring pass', async () => {
    const response = makeResponse();
    await handler(makeRequest('POST', '/api/admin/monitor'), response);
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.data.available, true);
    assert.equal(body.data.emitted.length, 0, 'conditions already notified must not re-emit');
  });

  rmSync(dir, { recursive: true, force: true });

  console.log(`Analytics & monitoring tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
