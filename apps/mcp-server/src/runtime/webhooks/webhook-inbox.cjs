'use strict';

/**
 * RADARMatrix Webhook Inbox — durable event ledger (directive: webhook gateway)
 *
 * The persistent record of every accepted event. Events move through the
 * lifecycle RECEIVED → AUTHENTICATED → VERIFIED → NORMALIZED → VALIDATED →
 * DEDUPLICATED → RECORDED → ENQUEUED → ACKNOWLEDGED. The ledger is the
 * durable source of truth; a duplicated webhook never creates a duplicated
 * task. File-backed for local development and unit tests; a D1-backed
 * adapter implements the same interface for production.
 *
 * Design rules:
 *   1. Durable, atomic writes — an acknowledged event is persisted.
 *   2. Append-only status history per event (no history rewriting).
 *   3. Sensitive payloads are never stored here — only payload references.
 *   4. Unique constraints on provider delivery IDs and idempotency keys are
 *      enforced by the idempotency store, not assumed here.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

class WebhookInboxError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookInboxError';
    this.code = code;
    Object.assign(this, details);
  }
}

const EVENT_STATUSES = ['RECEIVED', 'AUTHENTICATED', 'VERIFIED', 'NORMALIZED', 'VALIDATED', 'DEDUPLICATED', 'RECORDED', 'ENQUEUED', 'ACKNOWLEDGED', 'FAILED', 'REVIEW'];

function createWebhookInbox({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new WebhookInboxError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) return { events: [] };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || !Array.isArray(parsed.events)) throw new WebhookInboxError('CORRUPT_LEDGER', 'Webhook inbox is malformed');
    return parsed;
  }
  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  return {
    filePath: path,

    /** Record a normalized event. Returns the stored record. */
    record(event) {
      if (!event || !event.eventId) throw new WebhookInboxError('INVALID_EVENT', 'A normalized event with eventId is required');
      const state = load();
      if (state.events.some((e) => e.eventId === event.eventId)) {
        throw new WebhookInboxError('DUPLICATE_EVENT', `Event already recorded: ${event.eventId}`, { eventId: event.eventId });
      }
      const stored = {
        ...event,
        status: 'RECORDED',
        statusHistory: [{ status: 'RECORDED', at: now().toISOString() }],
      };
      state.events.push(stored);
      persist(state);
      return { ...stored };
    },

    /** Advance an event's processing status with an append-only history entry. */
    advanceStatus(eventId, status, { note = null } = {}) {
      if (!EVENT_STATUSES.includes(status)) throw new WebhookInboxError('INVALID_STATUS', `Unknown event status: ${status}`);
      const state = load();
      const event = state.events.find((e) => e.eventId === eventId);
      if (!event) throw new WebhookInboxError('EVENT_NOT_FOUND', `No event: ${eventId}`, { eventId });
      event.status = status;
      event.statusHistory = [...(event.statusHistory || []), { status, at: now().toISOString(), ...(note ? { note } : {}) }];
      event.updatedAt = now().toISOString();
      persist(state);
      return { ...event };
    },

    get(eventId) {
      const state = load();
      const event = state.events.find((e) => e.eventId === eventId);
      if (!event) throw new WebhookInboxError('EVENT_NOT_FOUND', `No event: ${eventId}`, { eventId });
      return { ...event };
    },

    list({ status = null, provider = null, processingStatus = null } = {}) {
      return load().events
        .filter((e) => !status || e.status === status)
        .filter((e) => !provider || e.sourceProvider === provider)
        .filter((e) => !processingStatus || e.processingStatus === processingStatus)
        .map((e) => ({ ...e }));
    },

    /** Events awaiting agent review (unroutable or needing a decision). */
    reviewQueue() {
      return this.list({ status: 'REVIEW' });
    },

    summary() {
      const events = load().events;
      const byStatus = {};
      for (const event of events) byStatus[event.status] = (byStatus[event.status] || 0) + 1;
      return { total: events.length, byStatus };
    },
  };
}

module.exports = { WebhookInboxError, EVENT_STATUSES, createWebhookInbox };
