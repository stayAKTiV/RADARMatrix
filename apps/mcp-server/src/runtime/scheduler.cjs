'use strict';

/**
 * RADARMatrix Scheduler (RADAR_AGENT_LOOP, Phase 1)
 *
 * The scheduler determines the next eligible job. It does not execute tasks:
 * execution belongs to the worker runtime. One scheduler path is provided —
 * due-task polling — which can be invoked manually, from a worker entry point
 * or from scheduled infrastructure once that infrastructure is verified to
 * exist. No cron or queue product is assumed to be provisioned.
 */

const loop = require('./agent-loop.cjs');

/**
 * Scheduler tick: recover expired worker leases, then list due tasks in
 * priority order (P0 first). Due = QUEUED, or RETRYABLE whose nextRetryAt has
 * passed. Returned tasks have NOT been claimed; the worker claims them.
 */
function tick(queue, { now = () => new Date() } = {}) {
  const recovered = queue.recoverExpiredLeases();
  const timestamp = now();
  const due = queue.list()
    .filter((t) => t.status === 'QUEUED'
      || (t.status === 'RETRYABLE' && t.nextRetryAt && new Date(t.nextRetryAt) <= timestamp))
    .sort((a, b) => loop.comparePriority(a.priority, b.priority) || a.createdAt.localeCompare(b.createdAt));
  return {
    at: timestamp.toISOString(),
    recoveredLeaseTaskIds: recovered,
    dueTaskIds: due.map((t) => t.id),
    dueTasks: due.map((t) => ({ id: t.id, kind: t.kind, priority: t.priority, status: t.status, agentId: t.agentId })),
  };
}

module.exports = { tick };
