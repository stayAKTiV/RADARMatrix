'use strict';

/**
 * RADARMatrix Webhook Verification (directive: webhook gateway)
 *
 * Provider-specific signature verification adapters. Every incoming event is
 * untrusted until its provider signature, timestamp and replay rules pass.
 *
 * Design rules (deliberate, do not relax):
 *   1. CONSTANT-TIME comparison for all signature checks (crypto.timingSafeEqual).
 *   2. Secrets come from secure configuration only — never from the request,
 *      never logged, never stored in the repository.
 *   3. Each provider uses ONLY its official scheme. No invented rules:
 *      GitHub HMAC-SHA256, generic HMAC-SHA256 with timestamp window,
 *      Telegram secret-token header, Discord Ed25519 (timestamp + signature).
 *   4. Verification failures are distinct error codes so the pipeline can
 *      classify them (never retried as transient failures).
 *   5. The raw request body is verified exactly as received — never parsed
 *      and re-serialized before verification.
 */

const crypto = require('node:crypto');

class WebhookVerificationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookVerificationError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Constant-time comparison of two hex strings (length-checked first). */
function constantTimeEqualHex(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function hmacSha256(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

function requireSecret(config, provider) {
  const secret = config && config.secret;
  if (!secret || typeof secret !== 'string' || secret.length === 0) {
    throw new WebhookVerificationError('SECRET_NOT_CONFIGURED', `${provider} webhook secret is not configured`);
  }
  return secret;
}

function requireHeader(headers, name) {
  const value = headers && headers[name.toLowerCase()];
  if (!value || typeof value !== 'string') {
    throw new WebhookVerificationError('MISSING_HEADER', `Required header missing: ${name}`, { header: name });
  }
  return value;
}

/**
 * GitHub: X-Hub-Signature-256 = sha256=<hex HMAC of raw body>.
 * Replay protection is by delivery ID (X-GitHub-Delivery) — GitHub sends no
 * timestamp header, so dedup of delivery IDs is the replay control.
 */
function verifyGitHub({ headers, rawBody, config, now = () => Date.now() }) {
  const secret = requireSecret(config, 'github');
  const signatureHeader = requireHeader(headers, 'x-hub-signature-256');
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader);
  if (!match) throw new WebhookVerificationError('INVALID_SIGNATURE_FORMAT', 'X-Hub-Signature-256 must be sha256=<64 hex chars>');
  const expected = hmacSha256(secret, rawBody);
  if (!constantTimeEqualHex(match[1], expected)) {
    throw new WebhookVerificationError('INVALID_SIGNATURE', 'GitHub signature verification failed');
  }
  const deliveryId = requireHeader(headers, 'x-github-delivery');
  const eventType = requireHeader(headers, 'x-github-event');
  return {
    provider: 'github',
    verified: true,
    deliveryId,
    eventType,
    verifiedAt: new Date(now()).toISOString(),
    verificationMethod: 'hmac_sha256_x_hub_signature_256',
  };
}

/**
 * Generic signed webhook: HMAC-SHA256 over `${timestamp}.${rawBody}` with
 * X-Timestamp and X-Signature headers. Replay protection via a timestamp
 * window (default 5 minutes) plus event-ID deduplication downstream.
 */
function verifyGeneric({ headers, rawBody, config, now = () => Date.now() }) {
  const secret = requireSecret(config, config && config.provider ? config.provider : 'generic');
  const timestampHeader = requireHeader(headers, 'x-timestamp');
  const signatureHeader = requireHeader(headers, 'x-signature');
  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) throw new WebhookVerificationError('INVALID_TIMESTAMP', 'X-Timestamp must be a unix epoch in seconds or milliseconds');
  const windowMs = config && config.replayWindowMs ? config.replayWindowMs : 5 * 60 * 1000;
  const timestampMs = timestampHeader.includes('.') || timestamp > 1e12 ? timestamp : timestamp * 1000;
  const age = Math.abs(now() - timestampMs);
  if (age > windowMs) throw new WebhookVerificationError('TIMESTAMP_OUT_OF_WINDOW', `Timestamp outside replay window (${Math.round(age / 1000)}s old)`, { ageMs: age });
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader) || /^([0-9a-f]{64})$/i.exec(signatureHeader);
  if (!match) throw new WebhookVerificationError('INVALID_SIGNATURE_FORMAT', 'X-Signature must be a sha256 hex digest');
  const expected = hmacSha256(secret, `${timestampHeader}.${rawBody.toString('utf8')}`);
  if (!constantTimeEqualHex(match[1], expected)) {
    throw new WebhookVerificationError('INVALID_SIGNATURE', 'Generic signature verification failed');
  }
  const eventId = headers['x-event-id'] || headers['idempotency-key'] || null;
  return {
    provider: config && config.provider ? config.provider : 'generic',
    verified: true,
    deliveryId: eventId,
    eventType: headers['x-event-type'] || null,
    verifiedAt: new Date(now()).toISOString(),
    verificationMethod: 'hmac_sha256_timestamped',
  };
}

/**
 * Telegram: secret-token header (X-Telegram-Bot-Api-Secret-Token) configured
 * when the bot webhook was set. Replay protection via update_id dedup.
 */
function verifyTelegram({ headers, config, now = () => Date.now() }) {
  const secret = requireSecret(config, 'telegram');
  const tokenHeader = requireHeader(headers, 'x-telegram-bot-api-secret-token');
  if (!constantTimeEqualHex(Buffer.from(tokenHeader).toString('hex'), Buffer.from(secret).toString('hex'))) {
    throw new WebhookVerificationError('INVALID_SECRET_TOKEN', 'Telegram secret token mismatch');
  }
  return {
    provider: 'telegram',
    verified: true,
    deliveryId: null, // update_id dedup happens at normalization
    eventType: 'telegram.update',
    verifiedAt: new Date(now()).toISOString(),
    verificationMethod: 'secret_token_header',
  };
}

/**
 * Discord interactions: Ed25519 signature over `${timestamp}${rawBody}` with
 * X-Signature-Ed25519 and X-Signature-Timestamp headers, verified against the
 * application's Ed25519 public key. Timestamp must be within tolerance.
 * NOTE: This is the Discord INTERACTIONS protocol — not generic webhooks.
 */
function verifyDiscord({ headers, rawBody, config, now = () => Date.now() }) {
  const publicKeyHex = config && (config.publicKey || config.publicKeyHex);
  if (!publicKeyHex || typeof publicKeyHex !== 'string') {
    throw new WebhookVerificationError('SECRET_NOT_CONFIGURED', 'Discord Ed25519 public key is not configured');
  }
  const timestampHeader = requireHeader(headers, 'x-signature-timestamp');
  const signatureHeader = requireHeader(headers, 'x-signature-ed25519');
  const timestampMs = Number(timestampHeader) * 1000;
  if (!Number.isFinite(timestampMs)) throw new WebhookVerificationError('INVALID_TIMESTAMP', 'X-Signature-Timestamp must be unix seconds');
  const toleranceMs = config && config.timestampToleranceMs ? config.timestampToleranceMs : 5 * 60 * 1000;
  if (Math.abs(now() - timestampMs) > toleranceMs) {
    throw new WebhookVerificationError('TIMESTAMP_OUT_OF_WINDOW', 'Discord timestamp outside tolerance');
  }
  let valid = false;
  try {
    // Discord sends the raw 32-byte Ed25519 public key; wrap it in SPKI DER.
    const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
    const rawKey = Buffer.from(publicKeyHex, 'hex');
    if (rawKey.length !== 32) throw new Error('Discord public key must be 32 bytes (64 hex chars)');
    const der = Buffer.concat([spkiPrefix, rawKey]);
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    const data = Buffer.concat([Buffer.from(timestampHeader, 'utf8'), rawBody]);
    const signature = Buffer.from(signatureHeader, 'hex');
    valid = crypto.verify(null, data, key, signature);
  } catch (error) {
    throw new WebhookVerificationError('VERIFICATION_ERROR', `Discord Ed25519 verification failed: ${error.message}`);
  }
  if (!valid) throw new WebhookVerificationError('INVALID_SIGNATURE', 'Discord Ed25519 signature verification failed');
  return {
    provider: 'discord',
    verified: true,
    deliveryId: headers['x-signature-timestamp'] || null,
    eventType: headers['x-discord-event-type'] || 'interaction',
    verifiedAt: new Date(now()).toISOString(),
    verificationMethod: 'ed25519_timestamped',
  };
}


/**
 * Composio V3 events: Standard-Webhooks-style signature. Headers are
 * webhook-id, webhook-timestamp and webhook-signature. The signature is
 * base64(HMAC-SHA256(secret, "{id}.{timestamp}.{rawBody}")), optionally
 * prefixed with "v1," and delivered as a space-separated list. The secret
 * may carry a "whsec_" prefix. Replay protection: timestamp tolerance
 * (default 300s) plus durable dedup of the webhook-id downstream.
 * This is Composio's OFFICIAL scheme — no invented rules.
 */
function verifyComposio({ headers, rawBody, config, now = () => Date.now() }) {
  const rawSecret = requireSecret(config, 'composio');
  const secret = rawSecret.startsWith('whsec_') ? rawSecret.slice('whsec_'.length) : rawSecret;
  const idHeader = requireHeader(headers, 'webhook-id');
  const timestampHeader = requireHeader(headers, 'webhook-timestamp');
  const signatureHeader = requireHeader(headers, 'webhook-signature');
  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) throw new WebhookVerificationError('INVALID_TIMESTAMP', 'webhook-timestamp must be unix seconds');
  const windowMs = config && config.replayWindowMs ? config.replayWindowMs : 5 * 60 * 1000;
  const age = Math.abs(now() - timestamp * 1000);
  if (age > windowMs) {
    throw new WebhookVerificationError('TIMESTAMP_OUT_OF_WINDOW', `webhook-timestamp outside tolerance (${Math.round(age / 1000)}s old)`, { ageMs: age });
  }
  const signingString = `${idHeader}.${timestampHeader}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', secret).update(signingString).digest('base64');
  const provided = signatureHeader
    .split(/\s+/)
    .map((part) => (part.startsWith('v1,') ? part.slice(3) : part))
    .filter(Boolean);
  if (provided.length === 0) {
    throw new WebhookVerificationError('INVALID_SIGNATURE_FORMAT', 'webhook-signature must be v1,<base64 digest>');
  }
  const ok = provided.some((candidate) => {
    const a = Buffer.from(candidate);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
  if (!ok) throw new WebhookVerificationError('INVALID_SIGNATURE', 'Composio signature verification failed');
  return {
    provider: 'composio',
    verified: true,
    deliveryId: idHeader,
    eventType: null, // event type comes from the signed body (V3 envelope)
    verifiedAt: new Date(now()).toISOString(),
    verificationMethod: 'hmac_sha256_standard_webhooks',
  };
}

const PROVIDER_VERIFIERS = {
  composio: verifyComposio,
  github: verifyGitHub,
  generic: verifyGeneric,
  telegram: verifyTelegram,
  discord: verifyDiscord,
};

/**
 * Verify a request against a provider adapter. Unknown providers are
 * rejected — verification rules are never invented for unknown schemes.
 */
function verifyRequest({ provider, headers, rawBody, config, now } = {}) {
  if (!provider || !PROVIDER_VERIFIERS[provider]) {
    throw new WebhookVerificationError('UNKNOWN_PROVIDER', `No verification adapter for provider: ${provider}`);
  }
  if (!Buffer.isBuffer(rawBody)) throw new WebhookVerificationError('INVALID_BODY', 'rawBody must be a Buffer of the exact request bytes');
  return PROVIDER_VERIFIERS[provider]({ headers, rawBody, config: config || {}, now });
}

module.exports = {
  WebhookVerificationError,
  constantTimeEqualHex,
  hmacSha256,
  verifyGitHub,
  verifyGeneric,
  verifyTelegram,
  verifyDiscord,
  verifyComposio,
  verifyRequest,
  PROVIDER_VERIFIERS,
};
