'use strict';

/**
 * RADARMatrix Webhook Idempotency (directive: webhook gateway)
 *
 * Deduplicates deliveries by provider delivery ID and idempotency key.
 * A duplicated webhook must never create duplicated agent tasks. The dedup
 * record is durable so restarts do not lose replay protection.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

class WebhookIdempotencyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookIdempotencyError';
    this.code = code;
    Object.assign(this, details);
  }
}

function createIdempotencyStore({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new WebhookIdempotencyError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) return { keys: {} };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed.keys !== 'object') throw new WebhookIdempotencyError('CORRUPT_STORE', 'Idempotency store is malformed');
    return parsed;
  }
  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  return {
    /**
     * Claim an idempotency key. Returns { duplicate: false, key } on first
     * sight, or { duplicate: true, firstSeenAt, eventId } when the key was
     * already claimed. The claim is durable and atomic per process.
     */
    claim({ provider, deliveryId = null, idempotencyKey, eventId = null } = {}) {
      const key = idempotencyKey || (deliveryId ? `${provider}:${deliveryId}` : null);
      if (!key) throw new WebhookIdempotencyError('MISSING_KEY', 'An idempotency key or delivery ID is required');
      const state = load();
      if (state.keys[key]) {
        return { duplicate: true, key, firstSeenAt: state.keys[key].firstSeenAt, eventId: state.keys[key].eventId };
      }
      state.keys[key] = { firstSeenAt: now().toISOString(), eventId, provider, deliveryId };
      persist(state);
      return { duplicate: false, key };
    },

    /** Check without claiming (for observability). */
    inspect({ provider, deliveryId = null, idempotencyKey = null } = {}) {
      const key = idempotencyKey || (deliveryId ? `${provider}:${deliveryId}` : null);
      if (!key) return { duplicate: false, key: null };
      const state = load();
      return state.keys[key]
        ? { duplicate: true, key, firstSeenAt: state.keys[key].firstSeenAt, eventId: state.keys[key].eventId }
        : { duplicate: false, key };
    },

    summary() {
      const state = load();
      return { trackedKeys: Object.keys(state.keys).length };
    },
  };
}

module.exports = { WebhookIdempotencyError, createIdempotencyStore };
