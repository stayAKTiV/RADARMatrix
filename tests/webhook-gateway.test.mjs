/**
 * Webhook Gateway End-to-End Tests (directive: webhook gateway, CI job 4)
 *
 * The full pipeline, verified end-to-end:
 *   signed GitHub webhook → policy → verification → normalization →
 *   validation → deduplication → durable record → routing → task dispatch →
 *   acknowledgement — then worker execution, verification and audit.
 *
 * Also covers: replay (no duplicate tasks), invalid signatures, missing
 * secrets, oversized payloads, wrong content types, wrong methods, unroutable
 * events into REVIEW, durability, audit chain integrity and safe errors.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');

const SECRET = 'github-webhook-test-secret';
const NOW = () => new Date('2026-12-18T20:00:00.000Z');

function signedGitHubRequest(payload, { secret = SECRET, deliveryId = 'delivery-1', event = 'push' } = {}) {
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

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-gateway-'));
  const taskQueue = createTaskQueue({ filePath: join(dir, 'tasks.json'), random: () => 1 });
  const gateway = createWebhookGateway({
    inboxFilePath: join(dir, 'inbox.json'),
    idempotencyFilePath: join(dir, 'idempotency.json'),
    auditFilePath: join(dir, 'audit.jsonl'),
    taskQueue,
    providerConfigs: { github: { secret: SECRET }, generic: { secret: SECRET } },
    now: NOW,
  });
  return { dir, taskQueue, gateway };
}

export async function runAllTests() {
  const failureLog = [];
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; failureLog.push(`${name}: ${String(error.message).replace(/\s+/g, ' ').slice(0, 140)}`);
      console.error(`  FAIL ${name}: ${error.message}`);
      console.error(`::error file=${f || 'tests'}::FAIL ${name}: ${String(error.message).slice(0, 200)}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; failureLog.push(`${name}: ${String(error.message).replace(/\s+/g, ' ').slice(0, 140)}`);
      console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- full pipeline ------------------------------------------------------------------
  const f = makeFixture();
  let firstResponse;
  await checkAsync('E2E: signed push webhook is verified, recorded, routed, dispatched and acknowledged', async () => {
    firstResponse = await f.gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD), context: {} });
    assert.equal(firstResponse.status, 202);
    assert.equal(firstResponse.body.success, true);
    assert.equal(firstResponse.body.status, 'ACKNOWLEDGED');
    assert.ok(firstResponse.body.eventId);
    assert.ok(firstResponse.body.taskId, 'a durable task must be dispatched');
    const event = f.gateway.inbox.get(firstResponse.body.eventId);
    assert.equal(event.status, 'ACKNOWLEDGED');
    assert.equal(event.verificationStatus, 'VERIFIED');
    assert.equal(event.sourceProvider, 'github');
    assert.equal(event.eventType, 'push');
    assert.equal(event.payloadSummary.repository, 'stayAKTiV/RADARMatrix');
    assert.equal(f.taskQueue.summary().total, 1);
  });
  await checkAsync('E2E: dispatched task executes through the real agent loop and verifies', async () => {
    const taskId = firstResponse.body.taskId;
    const task = f.taskQueue.get(taskId);
    assert.equal(task.agentId, 'radarforge_engineering_orchestrator', 'repository events route to engineering');
    const worker = createWorker({ queue: f.taskQueue, workerId: 'worker-A', now: NOW });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'completed');
    const done = f.taskQueue.get(taskId);
    assert.equal(done.status, 'COMPLETED');
    assert.ok(done.verification.passed);
    assert.equal(report.modelInvoked, false, 'honest deterministic plan execution');
    assert.ok(done.result && done.result.planId, 'deterministic plan must be recorded as the result');
  });
  check('E2E: audit chain is intact and hash-chained', () => {
    const verification = f.gateway.audit.verify();
    assert.equal(verification.intact, true);
    assert.ok(verification.records >= 5, 'lifecycle stages must be audited');
  });
  check('E2E: inbox persists durably across reload', () => {
    const { createWebhookInbox } = require('../apps/mcp-server/src/runtime/webhooks/webhook-inbox.cjs');
    const reloaded = createWebhookInbox({ filePath: f.gateway.inbox.filePath, now: NOW });
    assert.equal(reloaded.summary().total, 1);
    assert.equal(reloaded.list()[0].status, 'ACKNOWLEDGED');
  });

  // --- replay / idempotency ----------------------------------------------------------------
  await checkAsync('E2E: replayed delivery is acknowledged as duplicate with NO new task', async () => {
    const before = f.taskQueue.summary().total;
    const response = await f.gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-1' }), context: {} });
    assert.equal(response.status, 200);
    assert.equal(response.body.duplicate, true);
    assert.equal(f.taskQueue.summary().total, before, 'duplicate must not create a task');
  });

  // --- rejection paths ------------------------------------------------------------------------
  await checkAsync('E2E: invalid signature is rejected with 401 and records nothing', async () => {
    const response = await f.gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { secret: 'wrong-secret', deliveryId: 'delivery-2' }), context: {} });
    assert.equal(response.status, 401);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'INVALID_SIGNATURE');
    assert.equal(f.taskQueue.summary().total, 1, 'no task from rejected event');
    assert.equal(f.gateway.inbox.summary().total, 1, 'no event recorded from rejected request');
  });
  await checkAsync('E2E: missing signature is rejected', async () => {
    const request = signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-3' });
    delete request.headers['x-hub-signature-256'];
    const response = await f.gateway.handleRequest({ ...request, context: {} });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'MISSING_HEADER');
  });
  await checkAsync('E2E: missing webhook secret fails closed', async () => {
    const gateway = createWebhookGateway({
      inboxFilePath: join(f.dir, 'inbox2.json'),
      idempotencyFilePath: join(f.dir, 'idem2.json'),
      auditFilePath: join(f.dir, 'audit2.jsonl'),
      taskQueue: f.taskQueue,
      providerConfigs: {}, // no secret configured
      now: NOW,
    });
    const response = await gateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-4' }), context: {} });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'SECRET_NOT_CONFIGURED');
    assert.ok(!JSON.stringify(response.body).includes(SECRET), 'secret must never leak in responses');
  });
  await checkAsync('E2E: oversized payload is rejected with 413', async () => {
    const bigGateway = createWebhookGateway({
      inboxFilePath: join(f.dir, 'inbox3.json'),
      idempotencyFilePath: join(f.dir, 'idem3.json'),
      auditFilePath: join(f.dir, 'audit3.jsonl'),
      taskQueue: f.taskQueue,
      providerConfigs: { github: { secret: SECRET } },
      policyLimits: { maxBodyBytes: 100 },
      now: NOW,
    });
    const response = await bigGateway.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-5' }), context: {} });
    assert.equal(response.status, 413);
    assert.equal(response.body.error.code, 'PAYLOAD_TOO_LARGE');
  });
  await checkAsync('E2E: unsupported content type is rejected with 415', async () => {
    const request = signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-6' });
    request.headers['content-type'] = 'text/plain';
    const response = await f.gateway.handleRequest({ ...request, context: {} });
    assert.equal(response.status, 415);
    assert.equal(response.body.error.code, 'UNSUPPORTED_CONTENT_TYPE');
  });
  await checkAsync('E2E: non-POST methods are rejected with 405', async () => {
    const request = signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-7' });
    request.method = 'GET';
    const response = await f.gateway.handleRequest({ ...request, context: {} });
    assert.equal(response.status, 405);
    assert.equal(response.body.error.code, 'METHOD_NOT_ALLOWED');
  });
  await checkAsync('E2E: unknown providers are rejected', async () => {
    const request = signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'delivery-8' });
    request.provider = 'unknown-provider';
    const response = await f.gateway.handleRequest({ ...request, context: {} });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'UNKNOWN_PROVIDER');
  });

  // --- unroutable events ------------------------------------------------------------------------
  await checkAsync('E2E: unroutable event categories go to observable REVIEW, never discarded', async () => {
    // A social mention has a catalogue policy but no engine-routable signal.
    const payload = { text: 'hello from a fan' };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const timestamp = String(Math.floor(NOW().getTime() / 1000));
    // Generic scheme: HMAC-SHA256 over `${timestamp}.${rawBody}`.
    const signature = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
    const response = await f.gateway.handleRequest({
      provider: 'generic',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-timestamp': timestamp,
        'x-signature': `sha256=${signature}`,
        'x-event-id': 'social-1',
        'x-event-type': 'social.mention',
      },
      rawBody,
      context: {},
    });
    assert.equal(response.status, 202);
    assert.equal(response.body.status, 'REVIEW');
    assert.equal(f.taskQueue.summary().total, 1, 'review-state events must not create tasks');
    const events = f.gateway.inbox.list({ status: 'REVIEW' });
    assert.ok(events.length >= 1, 'review-state event must be observable in the inbox');
  });

  // --- rate limiting ------------------------------------------------------------------------------
  await checkAsync('E2E: per-provider rate limits are enforced with 429', async () => {
    const limited = createWebhookGateway({
      inboxFilePath: join(f.dir, 'inbox4.json'),
      idempotencyFilePath: join(f.dir, 'idem4.json'),
      auditFilePath: join(f.dir, 'audit4.jsonl'),
      taskQueue: f.taskQueue,
      providerConfigs: { github: { secret: SECRET } },
      policyLimits: { rateLimit: { maxRequests: 2, windowMs: 60000 } },
      now: NOW,
    });
    await limited.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'rl-1' }), context: { issuer: 'test' } });
    await limited.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'rl-2' }), context: { issuer: 'test' } });
    const response = await limited.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'rl-3' }), context: { issuer: 'test' } });
    assert.equal(response.status, 429);
    assert.equal(response.body.error.code, 'RATE_LIMITED');
  });

  // --- audit integrity (fail-closed / degraded) ---------------------------------------------------
  await checkAsync('E2E: audit persistence failure refuses the event (fail-closed, 503 AUDIT_UNAVAILABLE)', async () => {
    const failingAudit = { record: async () => { throw new Error('audit store unavailable'); } };
    const gw = createWebhookGateway({
      inboxFilePath: join(f.dir, 'inbox5.json'),
      idempotencyFilePath: join(f.dir, 'idem5.json'),
      audit: failingAudit,
      taskQueue: createTaskQueue({ filePath: join(f.dir, 'tasks-audit.json'), random: () => 1 }),
      providerConfigs: { github: { secret: SECRET } },
      now: NOW,
    });
    const response = await gw.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'audit-fail-1' }), context: {} });
    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'AUDIT_UNAVAILABLE');
    assert.equal(gw.auditFailures.length > 0, true, 'audit failure must be recorded, never silently swallowed');
    assert.equal(gw.inbox.list().length, 0, 'no event may be recorded when audit persistence fails');
  });

  await checkAsync('E2E: degraded audit policy proceeds but reports the failure explicitly', async () => {
    const failingAudit = { record: async () => { throw new Error('audit store unavailable'); } };
    const gw = createWebhookGateway({
      inboxFilePath: join(f.dir, 'inbox6.json'),
      idempotencyFilePath: join(f.dir, 'idem6.json'),
      audit: failingAudit,
      auditPolicy: 'degraded',
      taskQueue: f.taskQueue,
      providerConfigs: { github: { secret: SECRET } },
      now: NOW,
    });
    const response = await gw.handleRequest({ ...signedGitHubRequest(PUSH_PAYLOAD, { deliveryId: 'audit-degraded-1' }), context: {} });
    assert.equal(response.status, 202);
    assert.equal(gw.auditFailures.length > 0, true);
  });

  rmSync(f.dir, { recursive: true, force: true });

  console.log(`Webhook gateway E2E tests: ${passed} passed, ${failed} failed`);
    for (const entry of failureLog) console.error(`::error ::${entry}`);
if (failed > 0) throw new Error(`FAILURES in webhook-gateway.test.mjs: ${failureLog.join(' || ')}`);

  return { failed };
}
