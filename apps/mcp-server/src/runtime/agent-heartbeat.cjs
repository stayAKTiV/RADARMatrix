'use strict';

/**
 * RADARMatrix Agent Heartbeats (directive: event-driven automation, Phase D)
 *
 * Operational heartbeat registry. Agents and workers report ACTUAL state —
 * never merely "the process is alive":
 *   - operational mode: DISABLED, IDLE, MONITORING, READY, BUSY,
 *     WAITING_APPROVAL, DEGRADED, FAILED
 *   - health status, current task, queue backlog, failure count
 *   - last heartbeat / successful task / model invocation / knowledge refresh
 *   - available integrations
 *
 * File-backed for local development and tests; the D1 adapter
 * (d1-operations.ts) implements the same interface for production.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

const OPERATIONAL_MODES = ['DISABLED', 'IDLE', 'MONITORING', 'READY', 'BUSY', 'WAITING_APPROVAL', 'DEGRADED', 'FAILED'];
const HEALTH_STATUSES = ['HEALTHY', 'DEGRADED', 'UNHEALTHY', 'UNKNOWN'];

class HeartbeatError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HeartbeatError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Derive the operational mode from actual conditions. Never inferred from
 * process liveness.
 */
function deriveOperationalMode({ enabled = true, failed = false, degraded = false, waitingApproval = false, busy = false, monitoring = false } = {}) {
  if (!enabled) return 'DISABLED';
  if (failed) return 'FAILED';
  if (degraded) return 'DEGRADED';
  if (waitingApproval) return 'WAITING_APPROVAL';
  if (busy) return 'BUSY';
  if (monitoring) return 'MONITORING';
  return 'IDLE';
}

function createHeartbeatRegistry({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new HeartbeatError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) return { heartbeats: {} };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed.heartbeats !== 'object') throw new HeartbeatError('CORRUPT_STORE', 'Heartbeat store is malformed');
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

    /** Upsert an agent/worker heartbeat with actual operational state. */
    record(agentId, {
      operationalMode,
      healthStatus = 'UNKNOWN',
      currentTaskId = null,
      queueBacklog = 0,
      failureCount = 0,
      lastSuccessfulTaskAt = null,
      lastModelInvocationAt = null,
      lastKnowledgeRefreshAt = null,
      integrations = [],
      details = {},
    } = {}) {
      if (!agentId || typeof agentId !== 'string') throw new HeartbeatError('AGENT_REQUIRED', 'An agentId is required');
      if (!OPERATIONAL_MODES.includes(operationalMode)) {
        throw new HeartbeatError('INVALID_MODE', `Unknown operational mode: ${operationalMode}`, { operationalMode });
      }
      if (!HEALTH_STATUSES.includes(healthStatus)) throw new HeartbeatError('INVALID_HEALTH', `Unknown health status: ${healthStatus}`);
      const state = load();
      const timestamp = now().toISOString();
      const previous = state.heartbeats[agentId] || {};
      state.heartbeats[agentId] = {
        agentId,
        operationalMode,
        healthStatus,
        currentTaskId,
        queueBacklog,
        failureCount,
        lastHeartbeatAt: timestamp,
        lastSuccessfulTaskAt: lastSuccessfulTaskAt || previous.lastSuccessfulTaskAt || null,
        lastModelInvocationAt: lastModelInvocationAt || previous.lastModelInvocationAt || null,
        lastKnowledgeRefreshAt: lastKnowledgeRefreshAt || previous.lastKnowledgeRefreshAt || null,
        integrations,
        details,
        updatedAt: timestamp,
      };
      persist(state);
      return { ...state.heartbeats[agentId] };
    },

    get(agentId) {
      const state = load();
      const heartbeat = state.heartbeats[agentId];
      if (!heartbeat) throw new HeartbeatError('HEARTBEAT_NOT_FOUND', `No heartbeat for agent: ${agentId}`, { agentId });
      return { ...heartbeat };
    },

    list() {
      return Object.values(load().heartbeats).map((h) => ({ ...h }));
    },

    summary() {
      const heartbeats = Object.values(load().heartbeats);
      const byMode = {};
      const byHealth = {};
      for (const heartbeat of heartbeats) {
        byMode[heartbeat.operationalMode] = (byMode[heartbeat.operationalMode] || 0) + 1;
        byHealth[heartbeat.healthStatus] = (byHealth[heartbeat.healthStatus] || 0) + 1;
      }
      return { total: heartbeats.length, byMode, byHealth };
    },
  };
}

module.exports = { HeartbeatError, OPERATIONAL_MODES, HEALTH_STATUSES, deriveOperationalMode, createHeartbeatRegistry };
