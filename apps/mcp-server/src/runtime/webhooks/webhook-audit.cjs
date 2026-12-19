'use strict';

/**
 * RADARMatrix Webhook Audit (directive: webhook gateway)
 *
 * Append-only security audit events for the webhook pipeline. Every stage of
 * the lifecycle is recorded. Secrets, tokens, signatures and raw payloads are
 * NEVER written to the audit log — only metadata and safe references.
 */

const { readFileSync, appendFileSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const crypto = require('node:crypto');

class WebhookAuditError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookAuditError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Fields that must never appear in audit records. */
const FORBIDDEN_FIELDS = new Set(['secret', 'token', 'signature', 'authorization', 'apiKey', 'api_key', 'password', 'credential', 'rawBody', 'payload']);

function sanitize(entry) {
  const out = {};
  for (const [key, value] of Object.entries(entry || {})) {
    if (FORBIDDEN_FIELDS.has(key) || /secret|token|signature|credential|password/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function createWebhookAudit({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new WebhookAuditError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);
  const genesis = '0'.repeat(64);

  function lastHash() {
    if (!existsSync(path)) return genesis;
    const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length === 0) return genesis;
    return JSON.parse(lines[lines.length - 1]).hash;
  }

  return {
    filePath: path,

    /** Append a hash-chained audit event. Returns the record. */
    record(event) {
      const { eventType, provider = null, eventId = null, actorId = null, outcome = null, details = {} } = event || {};
      if (!eventType) throw new WebhookAuditError('INVALID_EVENT', 'An audit eventType is required');
      const body = sanitize({ eventType, provider, eventId, actorId, outcome, details, at: now().toISOString() });
      const prev = lastHash();
      const hash = crypto.createHash('sha256').update(JSON.stringify({ ...body, prev })).digest('hex');
      const record = { ...body, prev, hash };
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(record)}\n`);
      return record;
    },

    /** Verify the audit chain; returns the first broken link or null. */
    verify() {
      if (!existsSync(path)) return { intact: true, records: 0 };
      const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
      let prev = genesis;
      for (let i = 0; i < lines.length; i += 1) {
        const record = JSON.parse(lines[i]);
        const { hash, prev: recordPrev, ...body } = record;
        if (recordPrev !== prev) return { intact: false, brokenAt: i, reason: 'prev hash mismatch' };
        const expected = crypto.createHash('sha256').update(JSON.stringify({ ...body, prev: recordPrev })).digest('hex');
        if (expected !== hash) return { intact: false, brokenAt: i, reason: 'record hash mismatch' };
        prev = hash;
      }
      return { intact: true, records: lines.length };
    },

    list() {
      if (!existsSync(path)) return [];
      return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

module.exports = { WebhookAuditError, createWebhookAudit, sanitize };
