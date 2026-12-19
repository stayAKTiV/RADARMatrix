'use strict';

/**
 * RADARMatrix Continuous Operations (directive: Phase G)
 *
 * Pure evaluation layer for the production operating model:
 *   - worker heartbeats (actual state, never "process alive")
 *   - queue backlog, retry and dead-letter monitoring
 *   - stale-task / expired-lease detection
 *   - provider and integration health monitoring
 *   - operational alerts with configurable thresholds
 *   - founder control state (emergency stop) reflected honestly
 *   - incident history (opened on CRITICAL, resolved by an authorised actor)
 *
 * No I/O here: the D1 adapter (d1-continuous-ops.ts) persists the results.
 * Missing inputs are reported as UNKNOWN, never assumed healthy.
 */

const { evaluateSystemHealth, DEFAULT_THRESHOLDS } = require('./system-monitor.cjs');

const INCIDENT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'];

class ContinuousOpsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ContinuousOpsError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Evaluate the full operational health picture.
 *
 * @param {object} input
 * @param {object|null} input.queueSummary      { total, byStatus }
 * @param {Array|null}  input.heartbeats        heartbeat records
 * @param {object|null} input.providerLifecycle { authorized, providers: [{id, lifecycle}] }
 * @param {object|null} input.integrationSummary { totalIntegrations, stateCounts }
 * @param {boolean|null} input.processingPaused founder emergency stop state
 * @param {Array|null}  input.staleTasks        tasks with expired leases
 * @param {object}      [input.thresholds]
 * @param {Date}        [input.now]
 */
function evaluateOperationalHealth({
  queueSummary = null,
  heartbeats = null,
  providerLifecycle = null,
  integrationSummary = null,
  processingPaused = null,
  staleTasks = null,
  authenticationFailures = null,
  processingLatencyMs = null,
  taskSuccessRate = null,
  oldestQueuedAt = null,
  thresholds = {},
  now = () => new Date(),
} = {}) {
  const effective = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const alerts = [];
  const unknown = [];
  const timestamp = now();

  const base = evaluateSystemHealth({
    queue: queueSummary || undefined,
    heartbeats: heartbeats || undefined,
    authenticationFailures: authenticationFailures === null ? undefined : authenticationFailures,
    processingLatencyMs: processingLatencyMs === null ? undefined : processingLatencyMs,
    taskSuccessRate: taskSuccessRate === null ? undefined : taskSuccessRate,
    oldestQueuedAt: oldestQueuedAt || undefined,
  }, { thresholds: effective, now });

  alerts.push(...base.alerts);
  unknown.push(...base.unknownMetrics);

  // Retry monitoring: tasks waiting for a retry are a signal, not a failure.
  if (queueSummary && queueSummary.byStatus) {
    const retryable = queueSummary.byStatus.RETRYABLE || 0;
    if (retryable > (effective.maxRetryable || 25)) {
      alerts.push({
        severity: 'WARNING', category: 'retry_backlog',
        message: `${retryable} task(s) waiting for retry (threshold ${effective.maxRetryable || 25})`,
        metric: 'retryable', value: retryable, threshold: effective.maxRetryable || 25, at: timestamp.toISOString(),
      });
    }
  } else {
    unknown.push('retryable');
  }

  // Stale tasks / expired leases.
  if (Array.isArray(staleTasks)) {
    if (staleTasks.length > 0) {
      alerts.push({
        severity: 'WARNING', category: 'stale_tasks',
        message: `${staleTasks.length} task(s) have expired worker leases`,
        metric: 'staleTasks', value: staleTasks.length, threshold: 0, at: timestamp.toISOString(),
      });
    }
  } else {
    unknown.push('staleTasks');
  }

  // Provider health: a provider in FAILED state is a real signal.
  if (providerLifecycle && Array.isArray(providerLifecycle.providers)) {
    const failed = providerLifecycle.providers.filter((p) => p.lifecycle === 'FAILED');
    if (failed.length > 0) {
      alerts.push({
        severity: 'WARNING', category: 'provider_health',
        message: `${failed.length} provider(s) in FAILED state: ${failed.map((p) => p.id).join(', ')}`,
        metric: 'failedProviders', value: failed.length, threshold: 0, at: timestamp.toISOString(),
      });
    }
  } else {
    unknown.push('providerHealth');
  }

  // Integration health: integrations in UNAVAILABLE state.
  if (integrationSummary && integrationSummary.stateCounts) {
    const unavailable = integrationSummary.stateCounts.UNAVAILABLE || 0;
    if (unavailable > 0) {
      alerts.push({
        severity: 'WARNING', category: 'integration_health',
        message: `${unavailable} integration(s) in UNAVAILABLE state`,
        metric: 'unavailableIntegrations', value: unavailable, threshold: 0, at: timestamp.toISOString(),
      });
    }
  } else {
    unknown.push('integrationHealth');
  }

  // Founder control state: emergency stop is reported, not hidden.
  if (processingPaused === true) {
    alerts.push({
      severity: 'INFO', category: 'founder_control',
      message: 'Processing is paused by founder emergency stop (read-only monitoring continues)',
      metric: 'processingPaused', value: true, threshold: null, at: timestamp.toISOString(),
    });
  } else if (processingPaused === null) {
    unknown.push('founderControlState');
  }

  const critical = alerts.filter((a) => a.severity === 'CRITICAL').length;
  const status = critical > 0 ? 'CRITICAL' : alerts.some((a) => a.severity === 'WARNING') ? 'DEGRADED' : unknown.length > 0 ? 'UNKNOWN' : 'OK';

  return {
    status,
    alerts,
    unknownMetrics: unknown,
    evaluatedAt: timestamp.toISOString(),
    thresholds: effective,
    metrics: {
      queueTotal: queueSummary ? queueSummary.total : null,
      deadLetters: queueSummary && queueSummary.byStatus ? (queueSummary.byStatus.DEAD_LETTER || 0) : null,
      retryable: queueSummary && queueSummary.byStatus ? (queueSummary.byStatus.RETRYABLE || 0) : null,
      staleTasks: Array.isArray(staleTasks) ? staleTasks.length : null,
      heartbeatCount: Array.isArray(heartbeats) ? heartbeats.length : null,
      processingPaused,
    },
  };
}

/**
 * Deterministic run id for a scheduled health-check slot. Re-running the same
 * slot (retry, duplicate trigger) yields the same id, so the D1 adapter can
 * make the job idempotent.
 */
function healthCheckRunId(slot, now = () => new Date()) {
  const at = now();
  const bucket = slot || `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-${String(at.getUTCDate()).padStart(2, '0')}T${String(at.getUTCHours()).padStart(2, '0')}:${String(Math.floor(at.getUTCMinutes() / 5) * 5).padStart(2, '0')}`;
  return `health_${bucket}`;
}

/** Decide whether a health evaluation should open an incident. */
function shouldOpenIncident(evaluation) {
  return evaluation.status === 'CRITICAL';
}

module.exports = {
  ContinuousOpsError,
  INCIDENT_STATUSES,
  evaluateOperationalHealth,
  healthCheckRunId,
  shouldOpenIncident,
};
