/**
 * Notification System Tests (RADARMatrix 2, Phase 5)
 *
 * Validates the founder communication layer:
 *  - durable emission of real event notifications with validation
 *  - priority threshold surface (routine activity never floods the founder)
 *  - read state and batch marking
 *  - founder preferences, with honest channel configuration (only in-app)
 *  - worker emits real notifications for task events
 *  - the /api/notifications endpoints
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createNotificationStore } = require('../apps/mcp-server/src/runtime/notifications.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
const engine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

function makeRequest(method, url, body = null) {
  const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'viewer_000' };
  return request;
}
function makeResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body || ''; },
  };
}

const TEXT = 'Research company market size and competitor analysis for a music brand';

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  const dir = mkdtempSync(join(tmpdir(), 'notifications-'));
  const filePath = join(dir, 'notifications.json');
  const store = createNotificationStore({ filePath });

  // --- emission and validation --------------------------------------------------
  check('emission validates type, priority and title', () => {
    assert.throws(() => store.emit('not_a_type', { title: 'x' }), (e) => e.code === 'INVALID_TYPE');
    assert.throws(() => store.emit('system_event', { priority: 'P9', title: 'x' }), (e) => e.code === 'INVALID_PRIORITY');
    assert.throws(() => store.emit('system_event', {}), (e) => e.code === 'INVALID_TITLE');
  });
  check('notifications persist durably', () => {
    store.emit('system_event', { priority: 'P2', title: 'Persisted event', body: 'durable' });
    const reloaded = createNotificationStore({ filePath });
    assert.ok(reloaded.listAll().some((n) => n.title === 'Persisted event'));
  });

  // --- priority threshold ---------------------------------------------------------
  store.emit('task_completed', { priority: 'P3', title: 'Routine completion' });
  store.emit('approval_required', { priority: 'P1', title: 'Urgent approval' });
  store.emit('system_event', { priority: 'P4', title: 'Low priority noise' });
  check('default surface threshold hides routine P3/P4 from the founder list', () => {
    const surfaced = store.list();
    assert.ok(surfaced.some((n) => n.title === 'Urgent approval'));
    assert.ok(!surfaced.some((n) => n.title === 'Routine completion'), 'P3 must not flood the founder by default');
    assert.ok(!surfaced.some((n) => n.title === 'Low priority noise'));
  });
  check('the full centre retains every notification', () => {
    assert.ok(store.listAll().some((n) => n.title === 'Routine completion'));
    assert.ok(store.listAll().some((n) => n.title === 'Low priority noise'));
  });
  check('minPriority can be overridden per query', () => {
    const all = store.list({ minPriority: 'P4' });
    assert.ok(all.some((n) => n.title === 'Low priority noise'));
  });

  // --- read state -------------------------------------------------------------------
  check('markRead and markAllRead update read state durably', () => {
    const note = store.listAll().find((n) => n.title === 'Urgent approval');
    const read = store.markRead(note.id);
    assert.equal(read.read, true);
    assert.ok(read.readAt);
    assert.equal(store.list({ unreadOnly: true }).some((n) => n.id === note.id), false);
    const result = store.markAllRead();
    assert.ok(result.marked >= 1);
    assert.equal(store.list({ unreadOnly: true }).length, 0);
  });

  // --- preferences and honest channels -------------------------------------------------
  check('founder preferences update minPriority and batching', () => {
    const prefs = store.updatePreferences({ minPriority: 'P3', batching: false });
    assert.equal(prefs.minPriority, 'P3');
    assert.equal(prefs.batching, false);
    assert.ok(store.list().some((n) => n.title === 'Routine completion'), 'P3 now surfaced');
  });
  check('non-in-app channels cannot be enabled by preference', () => {
    assert.throws(() => store.updatePreferences({ channels: { email: true } }), (e) => e.code === 'CHANNEL_NOT_CONFIGURED');
    const channels = store.channelStates();
    assert.equal(channels.find((c) => c.channel === 'in_app').configured, true);
    assert.equal(channels.find((c) => c.channel === 'email').configured, false);
    assert.ok(channels.filter((c) => c.channel !== 'in_app').every((c) => c.enabled === false));
  });

  // --- worker emits real event notifications ---------------------------------------------
  await checkAsync('worker emits approval_required and task_completed notifications', async () => {
    const queue = createTaskQueue({ filePath: join(dir, 'tasks.json'), random: () => 1 });
    const worker = createWorker({ queue, workerId: 'worker-A', notifier: store });
    engine.submitTask(queue, { text: TEXT, input: { question: TEXT }, requiresApproval: true });
    engine.submitTask(queue, { text: TEXT, input: { question: TEXT } });
    await worker.runUntilIdle();
    const notes = store.listAll();
    assert.ok(notes.some((n) => n.type === 'approval_required' && n.priority === 'P1'), 'approval event emitted');
    assert.ok(notes.some((n) => n.type === 'task_completed'), 'completion event emitted');
    const approval = notes.find((n) => n.type === 'approval_required');
    assert.ok(approval.relatedTaskId, 'notification links to the task');
  });
  await checkAsync('worker emits task_blocked when a task reaches the dead-letter queue', async () => {
    const queue = createTaskQueue({ filePath: join(dir, 'tasks2.json'), random: () => 1 });
    const worker = createWorker({ queue, workerId: 'worker-A', notifier: store });
    queue.enqueue({ kind: 'agent.plan', agentId: 'no_such_agent', input: {} });
    await worker.runOnce();
    assert.ok(store.listAll().some((n) => n.type === 'task_blocked' && n.priority === 'P1'));
  });

  // --- endpoints ---------------------------------------------------------------------------
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, notifier: store });
  await checkAsync('GET /api/notifications returns centre, summary and honest channels', async () => {
    const response = makeResponse();
    await handler(makeRequest('GET', '/api/notifications?all=1'), response);
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.success, true);
    assert.ok(body.data.notifications.length > 0);
    assert.ok(body.data.summary.total > 0);
    assert.ok(body.data.channels.every((c) => typeof c.configured === 'boolean'));
  });
  await checkAsync('POST /api/notifications/read marks a notification read', async () => {
    const note = store.listAll()[0];
    store.updatePreferences({ minPriority: 'P4' });
    const response = makeResponse();
    await handler(makeRequest('POST', '/api/notifications/read', { id: note.id }), response);
    assert.equal(response.statusCode, 200);
    assert.equal(store.listAll().find((n) => n.id === note.id).read, true);
  });
  await checkAsync('GET and POST /api/notifications/preferences work and stay honest', async () => {
    const getResponse = makeResponse();
    await handler(makeRequest('GET', '/api/notifications/preferences'), getResponse);
    assert.equal(getResponse.statusCode, 200);
    const postResponse = makeResponse();
    await handler(makeRequest('POST', '/api/notifications/preferences', { minPriority: 'P2', batching: true }), postResponse);
    assert.equal(postResponse.statusCode, 200);
    const rejected = makeResponse();
    await handler(makeRequest('POST', '/api/notifications/preferences', { channels: { email: true } }), rejected);
    assert.equal(rejected.statusCode, 400, 'enabling an unconfigured channel must be rejected');
  });

  rmSync(dir, { recursive: true, force: true });

  console.log(`Notification tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
