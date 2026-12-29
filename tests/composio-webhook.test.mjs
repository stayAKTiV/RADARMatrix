/**
 * Composio V3 Webhook Tests (directive: composio integration)
 *
 *  - Official Composio (Standard-Webhooks) signature verification
 *  - Timestamp tolerance / replay rejection
 *  - Duplicate delivery dedup (durable idempotency)
 *  - V3 event normalization and REVIEW routing for unroutable events
 *  - Fail-closed behavior when the signing secret is missing
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const verification = require('../apps/mcp-server/src/runtime/webhooks/webhook-verification.cjs');
const normalization = require('../apps/mcp-server/src/runtime/webhooks/webhook-normalization.cjs');
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createComposioWebhookHandler } = await import('../apps/matrix-api/composio-webhook-routes.mjs');

const SECRET = 'whsec_test_composio_secret';
// Composio signs with the RAW secret; the whsec_ prefix is storage-only.
const SIGNING_SECRET = SECRET.startsWith('whsec_') ? SECRET.slice('whsec_'.length) : SECRET;
const NOW = Date.parse('2026-12-29T12:00:00.000Z');

function signedHeaders(body, id = 'msg_test_1', tsSeconds = Math.floor(NOW / 1000), secret = SECRET) {
  const signingString = `${id}.${tsSeconds}.${body.toString('utf8')}`;
  const signingSecret = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const sig = crypto.createHmac('sha256', signingSecret).update(signingString).digest('base64');
  return {
    'content-type': 'application/json',
    'webhook-id': id,
    'webhook-timestamp': String(tsSeconds),
    'webhook-signature': `v1,${sig}`,
  };
}

function triggerBody() {
  return Buffer.from(JSON.stringify({
    id: 'evt_test_trigger_1',
    type: 'composio.trigger.message',
    metadata: { trigger_slug: 'gmail_new_email', project_id: 'pr_test' },
    data: { subject: 'not stored', payload: 'redacted-in-tests' },
    timestamp: '2026-12-29T12:00:00.000Z',
  }));
}

function expiredBody() {
  return Buffer.from(JSON.stringify({
    id: 'evt_test_expired_1',
    type: 'composio.connected_account.expired',
    metadata: { project_id: 'pr_test', org_id: 'ok_test' },
    data: { id: 'ca_test_1', toolkit: { slug: 'gmail' }, status: 'EXPIRED', status_reason: 'OAuth refresh token expired' },
    timestamp: '2026-12-29T12:00:00.000Z',
  }));
}

function gatewayWithStores() {
  const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-composio-'));
  return {
    gateway: createWebhookGateway({
      inboxFilePath: join(dir, 'inbox.json'),
      idempotencyFilePath: join(dir, 'idempotency.json'),
      auditFilePath: join(dir, 'audit.json'),
      providerConfigs: { composio: { secret: SECRET, replayWindowMs: 5 * 60 * 1000 } },
    }),
    dir,
  };
}

export async function runAllTests() {
  const failureLog = [];
  const f = 'composio-webhook.test.mjs';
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

  const body = triggerBody();

  // --- Signature verification --------------------------------------------------
  check('Composio: valid signature verifies', () => {
    const result = verification.verifyRequest({
      provider: 'composio', headers: signedHeaders(body), rawBody: body, config: { secret: SECRET }, now: () => NOW,
    });
    assert.equal(result.verified, true);
    assert.equal(result.deliveryId, 'msg_test_1');
    assert.equal(result.verificationMethod, 'hmac_sha256_standard_webhooks');
  });
  check('Composio: invalid signature is rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'composio', headers: signedHeaders(body, 'msg_test_1', Math.floor(NOW / 1000), 'wrong-secret'), rawBody: body, config: { secret: SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });
  check('Composio: missing signature header is rejected', () => {
    const headers = signedHeaders(body);
    delete headers['webhook-signature'];
    assert.throws(
      () => verification.verifyRequest({ provider: 'composio', headers, rawBody: body, config: { secret: SECRET }, now: () => NOW }),
      (e) => e.code === 'MISSING_HEADER',
    );
  });
  check('Composio: timestamp outside tolerance is rejected (replay protection)', () => {
    const stale = Math.floor(NOW / 1000) - 60 * 10;
    assert.throws(
      () => verification.verifyRequest({ provider: 'composio', headers: signedHeaders(body, 'msg_test_1', stale), rawBody: body, config: { secret: SECRET }, now: () => NOW }),
      (e) => e.code === 'TIMESTAMP_OUT_OF_WINDOW',
    );
  });
  check('Composio: whsec_ secret prefix is accepted', () => {
    const result = verification.verifyRequest({
      provider: 'composio', headers: signedHeaders(body), rawBody: body, config: { secret: SECRET }, now: () => NOW,
    });
    assert.equal(result.verified, true);
  });
  check('Composio: tampered body is rejected', () => {
    const tampered = Buffer.from(body.toString('utf8').replace('gmail', 'outlook'));
    assert.throws(
      () => verification.verifyRequest({ provider: 'composio', headers: signedHeaders(body), rawBody: tampered, config: { secret: SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });

  // --- Normalization -----------------------------------------------------------
  check('Composio: trigger message normalizes to composio_integration category', () => {
    const verified = verification.verifyRequest({ provider: 'composio', headers: signedHeaders(body), rawBody: body, config: { secret: SECRET }, now: () => NOW });
    const event = normalization.normalizeEvent({ verification: verified, provider: 'composio', rawBody: body, now: () => new Date(NOW) });
    assert.equal(event.eventType, 'composio.trigger.message');
    assert.equal(event.category, 'composio_integration');
    assert.equal(event.requiresApproval, true);
    assert.equal(event.idempotencyKey, 'composio:evt_test_trigger_1');
    assert.equal(event.payloadSummary.triggerSlug, 'gmail_new_email');
    assert.ok(!JSON.stringify(event.payloadSummary).includes('not stored'));
  });
  check('Composio: connected_account.expired normalizes with toolkit metadata', () => {
    const expired = expiredBody();
    const verified = verification.verifyRequest({ provider: 'composio', headers: signedHeaders(expired, 'msg_test_2', Math.floor(NOW / 1000)), rawBody: expired, config: { secret: SECRET }, now: () => NOW });
    const event = normalization.normalizeEvent({ verification: verified, provider: 'composio', rawBody: expired, now: () => new Date(NOW) });
    assert.equal(event.eventType, 'composio.connected_account.expired');
    assert.equal(event.payloadSummary.toolkitSlug, 'gmail');
    assert.equal(event.payloadSummary.status, 'EXPIRED');
  });

  // --- Gateway lifecycle --------------------------------------------------------
  await checkAsync('Composio: valid delivery is persisted and routed to REVIEW (unknown routing signal)', async () => {
    const { gateway, dir } = gatewayWithStores();
    const res = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers: signedHeaders(body, 'msg_gw_1', Math.floor(Date.now() / 1000)), rawBody: body });
    assert.equal(res.status, 202);
    assert.equal(res.body.status, 'REVIEW');
    const res2 = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers: signedHeaders(body, 'msg_gw_1', Math.floor(Date.now() / 1000)), rawBody: body });
    assert.equal(res2.body.duplicate, true);
    assert.ok(dir);
  });
  await checkAsync('Composio: duplicate delivery is NOT processed twice', async () => {
    const { gateway } = gatewayWithStores();
    const first = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers: signedHeaders(body, 'msg_dup_1', Math.floor(Date.now() / 1000)), rawBody: body });
    const second = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers: signedHeaders(body, 'msg_dup_1', Math.floor(Date.now() / 1000)), rawBody: body });
    // The gateway returns the ORIGINAL eventId for duplicates — proof the
    // delivery was recognized, not re-processed.
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.eventId, first.body.eventId);
  });
  await checkAsync('Composio: expired-signature delivery is rejected by the gateway (fail closed)', async () => {
    const { gateway } = gatewayWithStores();
    const stale = Math.floor(NOW / 1000) - 60 * 10;
    const res = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers: signedHeaders(body, 'msg_gw_stale', stale), rawBody: body, context: {} })
      .catch((error) => ({ status: error.status, body: { error: { code: error.code } } }));
    assert.equal(res.status, 401);
  });

  // --- HTTP route module ----------------------------------------------------------
  await checkAsync('Composio: route module fails closed without the signing secret', async () => {
    const handler = createComposioWebhookHandler({ env: {} });
    let status = 0;
    const fakeRes = {
      writableEnded: false,
      writeHead(s) { status = s; },
      end(payload) { this.body = payload; },
    };
    await handler({ method: 'POST', headers: {}, on: () => {} }, fakeRes);
    assert.equal(status, 503);
    assert.ok(String(fakeRes.body).includes('WEBHOOK_SECRET_NOT_CONFIGURED'));
  });

  console.log(`composio-webhook: ${passed} passed, ${failed} failed`);
    for (const entry of failureLog) console.error(`::error ::${entry}`);
if (failed > 0) throw new Error(`FAILURES in composio-webhook.test.mjs: ${failureLog.join(' || ')}`);

  return failed;
}
