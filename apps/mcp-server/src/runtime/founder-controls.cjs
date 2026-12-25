'use strict';

/**
 * RADARMatrix Founder Controls (directive: event-driven automation, Phase D)
 *
 * Owner-controlled operational mutations: emergency stop (pause processing),
 * resume, provider pause, webhook source disable and event replay requests.
 *
 * Design rules (deliberate, do not relax):
 *   1. DEFAULT DENY. Every mutation requires an authorizer that explicitly
 *      approves the acting founder. Without one, mutations are refused.
 *   2. AUDITED. Every accepted mutation is recorded in an append-only audit
 *      log (hash-chained webhook audit or an injected audit sink).
 *   3. EMERGENCY STOP pauses CONSEQUENTIAL execution (task consumption) while
 *      safe read-only monitoring stays available.
 *   4. File-backed for local development and tests; the D1 adapter
 *      (d1-operations.ts) implements the same interface for production so all
 *      Worker isolates share the same control state.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

class FounderControlError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FounderControlError';
    this.code = code;
    Object.assign(this, details);
  }
}

const GLOBAL_PAUSE_KEY = 'processing';
const PROVIDER_PAUSE_PREFIX = 'provider:';
const SOURCE_DISABLE_PREFIX = 'source:';
const REPLAY_PREFIX = 'replay:';

function createFounderControls({
  filePath,
  audit = null,
  authorizer = null,
  now = () => new Date(),
} = {}) {
  if (!filePath) throw new FounderControlError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) return { controls: {} };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed.controls !== 'object') throw new FounderControlError('CORRUPT_STORE', 'Founder controls store is malformed');
    return parsed;
  }
  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  async function recordAudit(entry) {
    if (!audit) return;
    try {
      if (typeof audit.record === 'function') await audit.record(entry);
    } catch { /* audit failure never masks the control outcome */ }
  }

  /** Default-deny authorization gate. */
  async function authorize(actorId, action, authorization) {
    if (!actorId || typeof actorId !== 'string') {
      throw new FounderControlError('ACTOR_REQUIRED', 'An actorId is required for founder controls');
    }
    let allowed = false;
    if (typeof authorizer === 'function') {
      allowed = await authorizer({ actorId, action, authorization });
    }
    if (!allowed) {
      await recordAudit({ eventType: 'founder_control.denied', actorId, outcome: 'denied', details: { action } });
      throw new FounderControlError('UNAUTHORIZED', `Founder authorization required for: ${action}`, { action });
    }
    return true;
  }

  async function mutate(key, value, { actorId, action, authorization }) {
    await authorize(actorId, action, authorization);
    const state = load();
    state.controls[key] = { value, updatedAt: now().toISOString(), updatedBy: actorId };
    persist(state);
    await recordAudit({ eventType: `founder_control.${action}`, actorId, outcome: 'applied', details: { key } });
    return { key, value, updatedAt: state.controls[key].updatedAt, updatedBy: actorId };
  }

  return {
    filePath: path,

    /** Emergency stop: pause consequential execution (task consumption). */
    async emergencyStop({ actorId, authorization } = {}) {
      return mutate(GLOBAL_PAUSE_KEY, { paused: true, reason: 'emergency_stop' }, { actorId, action: 'emergency_stop', authorization });
    },

    /** Resume processing after an emergency stop or pause. */
    async resumeProcessing({ actorId, authorization } = {}) {
      return mutate(GLOBAL_PAUSE_KEY, { paused: false }, { actorId, action: 'resume', authorization });
    },

    /** Pause or resume a provider's ingress. */
    async setProviderPaused(provider, paused, { actorId, authorization } = {}) {
      if (!provider || typeof provider !== 'string') throw new FounderControlError('PROVIDER_REQUIRED', 'A provider is required');
      return mutate(`${PROVIDER_PAUSE_PREFIX}${provider}`, { paused: Boolean(paused) }, { actorId, action: paused ? 'provider_pause' : 'provider_resume', authorization });
    },

    /** Disable or re-enable a webhook source. */
    async setSourceDisabled(source, disabled, { actorId, authorization } = {}) {
      if (!source || typeof source !== 'string') throw new FounderControlError('SOURCE_REQUIRED', 'A source is required');
      return mutate(`${SOURCE_DISABLE_PREFIX}${source}`, { disabled: Boolean(disabled) }, { actorId, action: disabled ? 'source_disable' : 'source_enable', authorization });
    },

    /** Request an owner-controlled replay of a verified event (observable). */
    async requestReplay(eventId, { actorId, authorization } = {}) {
      if (!eventId || typeof eventId !== 'string') throw new FounderControlError('EVENT_REQUIRED', 'An eventId is required');
      return mutate(`${REPLAY_PREFIX}${eventId}`, { requested: true }, { actorId, action: 'replay_requested', authorization });
    },

    /** Read-only state (safe during an emergency stop). */
    async isProcessingPaused() {
      const control = load().controls[GLOBAL_PAUSE_KEY];
      return Boolean(control && control.value && control.value.paused);
    },

    async isProviderPaused(provider) {
      const control = load().controls[`${PROVIDER_PAUSE_PREFIX}${provider}`];
      return Boolean(control && control.value && control.value.paused);
    },

    async isSourceDisabled(source) {
      const control = load().controls[`${SOURCE_DISABLE_PREFIX}${source}`];
      return Boolean(control && control.value && control.value.disabled);
    },

    async list() {
      return Object.entries(load().controls).map(([key, control]) => ({ key, ...control }));
    },
  };
}

module.exports = { FounderControlError, createFounderControls };
