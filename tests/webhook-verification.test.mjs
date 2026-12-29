/**
 * Webhook Verification Tests (directive: webhook gateway, CI job 3)
 *
 * Provider-specific signature verification:
 *  - GitHub: valid/invalid/missing/malformed signatures, delivery IDs
 *  - Generic: HMAC with timestamp window, replay rejection
 *  - Telegram: secret-token header verification
 *  - Discord: Ed25519 interaction verification with real keypairs
 *  - Constant-time comparison and unknown-provider rejection
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const verification = require('../apps/mcp-server/src/runtime/webhooks/webhook-verification.cjs');

const GITHUB_SECRET = 'test-github-secret';
const NOW = Date.parse('2026-12-18T20:00:00.000Z');

function githubHeaders(body, secret = GITHUB_SECRET) {
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return {
    'x-hub-signature-256': `sha256=${signature}`,
    'x-github-delivery': 'test-delivery-123',
    'x-github-event': 'push',
  };
}

export async function runAllTests() {
  const failureLog = [];
  const f = 'webhook-verification.test.mjs';
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; failureLog.push(`${name}: ${String(error.message).replace(/\s+/g, ' ').slice(0, 140)}`);
      console.error(`  FAIL ${name}: ${error.message}`);
      console.error(`::error file=${f || 'tests'}::FAIL ${name}: ${String(error.message).slice(0, 200)}`); }
  };

  const body = Buffer.from(JSON.stringify({ ref: 'refs/heads/main', commits: [{ id: 'abc123' }] }));

  // --- GitHub ------------------------------------------------------------------
  check('GitHub: valid signature verifies and extracts delivery metadata', () => {
    const result = verification.verifyRequest({
      provider: 'github',
      headers: githubHeaders(body),
      rawBody: body,
      config: { secret: GITHUB_SECRET },
      now: () => NOW,
    });
    assert.equal(result.verified, true);
    assert.equal(result.deliveryId, 'test-delivery-123');
    assert.equal(result.eventType, 'push');
    assert.equal(result.verificationMethod, 'hmac_sha256_x_hub_signature_256');
  });
  check('GitHub: invalid signature is rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers: githubHeaders(body, 'wrong-secret'), rawBody: body, config: { secret: GITHUB_SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });
  check('GitHub: missing signature header is rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers: { 'x-github-delivery': 'd' }, rawBody: body, config: { secret: GITHUB_SECRET }, now: () => NOW }),
      (e) => e.code === 'MISSING_HEADER',
    );
  });
  check('GitHub: malformed signature format is rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers: { ...githubHeaders(body), 'x-hub-signature-256': 'sha256=nothex' }, rawBody: body, config: { secret: GITHUB_SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE_FORMAT',
    );
  });
  check('GitHub: missing secret configuration fails closed', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers: githubHeaders(body), rawBody: body, config: {}, now: () => NOW }),
      (e) => e.code === 'SECRET_NOT_CONFIGURED',
    );
  });
  check('GitHub: tampered body fails verification (signature covers exact bytes)', () => {
    const headers = githubHeaders(body);
    const tampered = Buffer.from(JSON.stringify({ ref: 'refs/heads/evil' }));
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers, rawBody: tampered, config: { secret: GITHUB_SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });

  // --- generic -------------------------------------------------------------------
  const GENERIC_SECRET = 'generic-secret';
  function genericHeaders(timestampSec, secret = GENERIC_SECRET, bodyBuffer = body) {
    const signature = crypto.createHmac('sha256', secret).update(`${timestampSec}.${bodyBuffer.toString('utf8')}`).digest('hex');
    return { 'x-timestamp': String(timestampSec), 'x-signature': `sha256=${signature}`, 'x-event-id': 'evt-1', 'x-event-type': 'push' };
  }
  check('generic: valid timestamped HMAC verifies', () => {
    const ts = Math.floor(NOW / 1000);
    const result = verification.verifyRequest({ provider: 'generic', headers: genericHeaders(ts), rawBody: body, config: { secret: GENERIC_SECRET, provider: 'generic' }, now: () => NOW });
    assert.equal(result.verified, true);
    assert.equal(result.deliveryId, 'evt-1');
  });
  check('generic: timestamp outside replay window is rejected', () => {
    const oldTs = Math.floor((NOW - 10 * 60 * 1000) / 1000);
    assert.throws(
      () => verification.verifyRequest({ provider: 'generic', headers: genericHeaders(oldTs), rawBody: body, config: { secret: GENERIC_SECRET }, now: () => NOW }),
      (e) => e.code === 'TIMESTAMP_OUT_OF_WINDOW',
    );
  });
  check('generic: invalid signature is rejected', () => {
    const ts = Math.floor(NOW / 1000);
    assert.throws(
      () => verification.verifyRequest({ provider: 'generic', headers: genericHeaders(ts, 'wrong'), rawBody: body, config: { secret: GENERIC_SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });

  // --- Telegram -------------------------------------------------------------------
  check('Telegram: valid secret token verifies', () => {
    const result = verification.verifyRequest({
      provider: 'telegram',
      headers: { 'x-telegram-bot-api-secret-token': 'telegram-secret' },
      rawBody: body,
      config: { secret: 'telegram-secret' },
      now: () => NOW,
    });
    assert.equal(result.verified, true);
    assert.equal(result.verificationMethod, 'secret_token_header');
  });
  check('Telegram: wrong secret token is rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'telegram', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, rawBody: body, config: { secret: 'telegram-secret' }, now: () => NOW }),
      (e) => e.code === 'INVALID_SECRET_TOKEN',
    );
  });

  // --- Discord Ed25519 ---------------------------------------------------------------
  check('Discord: valid Ed25519 interaction signature verifies', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const rawPublicKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    const timestampSec = Math.floor(NOW / 1000);
    const data = Buffer.concat([Buffer.from(String(timestampSec)), body]);
    const signature = crypto.sign(null, data, privateKey).toString('hex');
    const result = verification.verifyRequest({
      provider: 'discord',
      headers: { 'x-signature-timestamp': String(timestampSec), 'x-signature-ed25519': signature },
      rawBody: body,
      config: { publicKey: rawPublicKey },
      now: () => NOW,
    });
    assert.equal(result.verified, true);
    assert.equal(result.verificationMethod, 'ed25519_timestamped');
  });
  check('Discord: invalid Ed25519 signature is rejected', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const rawPublicKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    const timestampSec = Math.floor(NOW / 1000);
    const otherKey = crypto.generateKeyPairSync('ed25519').privateKey;
    const signature = crypto.sign(null, Buffer.concat([Buffer.from(String(timestampSec)), body]), otherKey).toString('hex');
    void privateKey;
    assert.throws(
      () => verification.verifyRequest({ provider: 'discord', headers: { 'x-signature-timestamp': String(timestampSec), 'x-signature-ed25519': signature }, rawBody: body, config: { publicKey: rawPublicKey }, now: () => NOW }),
      (e) => e.code === 'INVALID_SIGNATURE',
    );
  });
  check('Discord: timestamp outside tolerance is rejected', () => {
    const { publicKey } = crypto.generateKeyPairSync('ed25519');
    const rawPublicKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    const oldTs = Math.floor((NOW - 10 * 60 * 1000) / 1000);
    assert.throws(
      () => verification.verifyRequest({ provider: 'discord', headers: { 'x-signature-timestamp': String(oldTs), 'x-signature-ed25519': 'aa'.repeat(64) }, rawBody: body, config: { publicKey: rawPublicKey }, now: () => NOW }),
      (e) => e.code === 'TIMESTAMP_OUT_OF_WINDOW',
    );
  });

  // --- general -------------------------------------------------------------------------
  check('unknown providers are rejected — no invented verification rules', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'slack', headers: {}, rawBody: body, config: {}, now: () => NOW }),
      (e) => e.code === 'UNKNOWN_PROVIDER',
    );
  });
  check('constant-time comparison handles equal and unequal values safely', () => {
    assert.equal(verification.constantTimeEqualHex('aa'.repeat(32), 'aa'.repeat(32)), true);
    assert.equal(verification.constantTimeEqualHex('aa'.repeat(32), 'bb'.repeat(32)), false);
    assert.equal(verification.constantTimeEqualHex('aa', 'aa'.repeat(32)), false, 'length mismatch must not throw');
  });
  check('non-Buffer raw bodies are rejected', () => {
    assert.throws(
      () => verification.verifyRequest({ provider: 'github', headers: githubHeaders(body), rawBody: 'string-body', config: { secret: GITHUB_SECRET }, now: () => NOW }),
      (e) => e.code === 'INVALID_BODY',
    );
  });

  console.log(`Webhook verification tests: ${passed} passed, ${failed} failed`);
    for (const entry of failureLog) console.error(`::error ::${entry}`);
if (failed > 0) throw new Error(`FAILURES in webhook-verification.test.mjs: ${failureLog.join(' || ')}`);

  return { failed };
}
