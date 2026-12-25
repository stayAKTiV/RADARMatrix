'use strict';

/**
 * RADARMatrix System Monitor (directive: event-driven automation, Phase D)
 *
 * System-level monitoring with CONFIGURABLE thresholds. Evaluates actual
 * metrics (queue depth/age, dead letters, retries, authentication failures,
 * processing latency, success rate, heartbeats) and produces alerts when
 * critical thresholds are crossed. Alerts are returned for the caller to
 * record/notify — this module performs no I/O and sends no notifications.
 *
 * Design rules:
 *   1. Thresholds are configurable; no hardcoded business assumptions.
 *   2. Missing metrics are reported as UNKNOWN, never assumed healthy.
 *   3. Alert severity is derived from the crossed threshold, honestly.
 */

const DEFAULT_THRESHOLDS = {
  maxQueueDepth: 100,
  maxQueueAgeMs: 15 * 60 * 1000,
  maxDeadLetters: 5,
  maxFailureCountPerAgent: 5,
  maxAuthenticationFailures: 10,
  maxProcessingLatencyMs: 30 * 1000,
  minTaskSuccessRate: 0.95,
  maxHeartbeatAgeMs: 10 * 60 * 1000,
};

class SystemMonitorError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SystemMonitorError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Evaluate metrics against thresholds.
 *
 * @param {object} metrics
 * @param {object} [metrics.queue]      task queue summary ({total, byStatus}) or null
 * @param {number} [metrics.oldestQueuedAt]  ISO timestamp of oldest queued task
 * @param {number} [metrics.authenticationFailures] count since last evaluation
 * @param {number} [metrics.processingLatencyMs]   last event processing latency
 * @param {number} [metrics.taskSuccessRate]       0..1 or null when unknown
 * @param {Array}  [metrics.heartbeats]            heartbeat records
 * @param {object} [thresholds]         partial threshold overrides
 * @param {Date}   [now]
 */
function evaluateSystemHealth(metrics = {}, { thresholds = {}, now = () => new Date() } = {}) {
  const effective = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const timestamp = now();
  const alerts = [];
  const unknown = [];

  const addAlert = (severity, category, message, metric, value, threshold) => {
    alerts.push({ severity, category, message, metric, value: value ?? null, threshold: threshold ?? null, at: timestamp.toISOString() });
  };

  // Queue depth.
  if (metrics.queue && typeof metrics.queue.total === 'number') {
    if (metrics.queue.total > effective.maxQueueDepth) {
      addAlert('WARNING', 'queue_depth', `Queue depth ${metrics.queue.total} exceeds threshold ${effective.maxQueueDepth}`, 'queueDepth', metrics.queue.total, effective.maxQueueDepth);
    }
  } else {
    unknown.push('queueDepth');
  }

  // Queue age (oldest queued task).
  if (metrics.oldestQueuedAt) {
    const ageMs = timestamp.getTime() - new Date(metrics.oldestQueuedAt).getTime();
    if (ageMs > effective.maxQueueAgeMs) {
      addAlert('WARNING', 'queue_age', `Oldest queued task is ${Math.round(ageMs / 1000)}s old (threshold ${Math.round(effective.maxQueueAgeMs / 1000)}s)`, 'queueAgeMs', Math.round(ageMs), effective.maxQueueAgeMs);
    }
  }

  // Dead letters.
  const deadLetters = metrics.queue && metrics.queue.byStatus ? (metrics.queue.byStatus.DEAD_LETTER || 0) : null;
  if (deadLetters !== null) {
    if (deadLetters > effective.maxDeadLetters) {
      addAlert('CRITICAL', 'dead_letters', `${deadLetters} task(s) in the dead-letter queue (threshold ${effective.maxDeadLetters})`, 'deadLetters', deadLetters, effective.maxDeadLetters);
    }
  } else {
    unknown.push('deadLetters');
  }

  // Per-agent failure counts and heartbeat freshness.
  if (Array.isArray(metrics.heartbeats)) {
    for (const heartbeat of metrics.heartbeats) {
      if (heartbeat.failureCount > effective.maxFailureCountPerAgent) {
        addAlert('WARNING', 'agent_failures', `Agent ${heartbeat.agentId} has ${heartbeat.failureCount} failure(s) (threshold ${effective.maxFailureCountPerAgent})`, 'failureCount', heartbeat.failureCount, effective.maxFailureCountPerAgent);
      }
      const lastHeartbeat = new Date(heartbeat.lastHeartbeatAt).getTime();
      if (timestamp.getTime() - lastHeartbeat > effective.maxHeartbeatAgeMs) {
        addAlert('WARNING', 'heartbeat_stale', `Agent ${heartbeat.agentId} heartbeat is stale (mode ${heartbeat.operationalMode})`, 'heartbeatAgeMs', Math.round(timestamp.getTime() - lastHeartbeat), effective.maxHeartbeatAgeMs);
      }
      if (heartbeat.operationalMode === 'FAILED' || heartbeat.healthStatus === 'UNHEALTHY') {
        addAlert('CRITICAL', 'agent_unhealthy', `Agent ${heartbeat.agentId} reports ${heartbeat.operationalMode}/${heartbeat.healthStatus}`, 'agentHealth', heartbeat.operationalMode, null);
      }
    }
  } else {
    unknown.push('heartbeats');
  }

  // Authentication failures (security signal — never retried as transient).
  if (typeof metrics.authenticationFailures === 'number') {
    if (metrics.authenticationFailures > effective.maxAuthenticationFailures) {
      addAlert('CRITICAL', 'authentication_failures', `${metrics.authenticationFailures} webhook authentication failure(s) (threshold ${effective.maxAuthenticationFailures})`, 'authenticationFailures', metrics.authenticationFailures, effective.maxAuthenticationFailures);
    }
  } else {
    unknown.push('authenticationFailures');
  }

  // Processing latency.
  if (typeof metrics.processingLatencyMs === 'number') {
    if (metrics.processingLatencyMs > effective.maxProcessingLatencyMs) {
      addAlert('WARNING', 'processing_latency', `Event processing latency ${Math.round(metrics.processingLatencyMs)}ms exceeds threshold ${effective.maxProcessingLatencyMs}ms`, 'processingLatencyMs', Math.round(metrics.processingLatencyMs), effective.maxProcessingLatencyMs);
    }
  } else {
    unknown.push('processingLatencyMs');
  }

  // Task success rate.
  if (typeof metrics.taskSuccessRate === 'number') {
    if (metrics.taskSuccessRate < effective.minTaskSuccessRate) {
      addAlert('CRITICAL', 'task_success_rate', `Task success rate ${(metrics.taskSuccessRate * 100).toFixed(1)}% below threshold ${(effective.minTaskSuccessRate * 100).toFixed(1)}%`, 'taskSuccessRate', metrics.taskSuccessRate, effective.minTaskSuccessRate);
    }
  } else {
    unknown.push('taskSuccessRate');
  }

  const critical = alerts.filter((a) => a.severity === 'CRITICAL').length;
  const status = critical > 0 ? 'CRITICAL' : alerts.length > 0 ? 'DEGRADED' : unknown.length > 0 ? 'UNKNOWN' : 'OK';
  return { status, alerts, unknownMetrics: unknown, evaluatedAt: timestamp.toISOString(), thresholds: effective };
}

module.exports = { SystemMonitorError, DEFAULT_THRESHOLDS, evaluateSystemHealth };
