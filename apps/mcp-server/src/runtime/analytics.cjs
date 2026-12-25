'use strict';

/**
 * RADARMatrix Analytics & Continuous Monitoring (directive sections 7, 13, 19)
 *
 * Aggregates ACTUAL task-queue execution history into operational metrics and
 * monitors queue health, emitting real notifications for founder-relevant
 * conditions. Nothing is simulated: every metric is computed from persisted
 * task records and execution logs.
 *
 * Design rules (deliberate, do not relax):
 *   1. REAL DATA ONLY. Metrics derive from persisted tasks and their execution
 *      logs; no fabricated activity or performance numbers.
 *   2. MONITORING IS IDEMPOTENT. Repeated monitoring passes do not spam the
 *      founder: a condition is notified once per task, not on every pass.
 *   3. READ-ONLY. Analytics and monitoring never mutate tasks; monitoring
 *      only emits notifications through the notification store.
 */

const loop = require('./agent-loop.cjs');

/** Compute operational analytics from a task queue. */
function computeAnalytics({ taskQueue }) {
  if (!taskQueue) {
    return { available: false, reason: 'NO_TASK_QUEUE_CONFIGURED' };
  }
  const tasks = taskQueue.list();
  const byStatus = {};
  for (const task of tasks) byStatus[task.status] = (byStatus[task.status] || 0) + 1;

  const completed = tasks.filter((t) => t.status === 'COMPLETED');
  const failed = tasks.filter((t) => t.status === 'FAILED' || t.status === 'DEAD_LETTER');
  const terminal = tasks.filter((t) => loop.isTerminal(t.status));

  const byPriority = {};
  for (const task of tasks) byPriority[task.priority] = (byPriority[task.priority] || 0) + 1;

  const byDepartment = {};
  for (const task of tasks) {
    const key = task.departmentId || 'unassigned';
    if (!byDepartment[key]) byDepartment[key] = { total: 0, completed: 0, failed: 0 };
    byDepartment[key].total += 1;
    if (task.status === 'COMPLETED') byDepartment[key].completed += 1;
    if (task.status === 'FAILED' || task.status === 'DEAD_LETTER') byDepartment[key].failed += 1;
  }

  const byAgent = {};
  for (const task of tasks) {
    const key = task.agentId || 'unassigned';
    if (!byAgent[key]) byAgent[key] = { total: 0, completed: 0, failed: 0, attempts: 0 };
    byAgent[key].total += 1;
    byAgent[key].attempts += task.attempts || 0;
    if (task.status === 'COMPLETED') byAgent[key].completed += 1;
    if (task.status === 'FAILED' || task.status === 'DEAD_LETTER') byAgent[key].failed += 1;
  }
  for (const stats of Object.values(byAgent)) {
    stats.averageAttempts = stats.total > 0 ? Number((stats.attempts / stats.total).toFixed(2)) : 0;
  }

  // Activity feed: significant events from execution logs, newest first.
  const activity = [];
  for (const task of tasks) {
    for (const entry of task.executionLog || []) {
      if (['created', 'claimed', 'transition:COMPLETED', 'transition:DEAD_LETTER', 'transition:APPROVAL_WAITING', 'approval:APPROVE', 'approval:REJECT'].includes(entry.event)) {
        activity.push({ at: entry.at, taskId: task.id, event: entry.event, agentId: task.agentId || null });
      }
    }
  }
  activity.sort((a, b) => b.at.localeCompare(a.at));

  return {
    available: true,
    generatedAt: new Date().toISOString(),
    overview: {
      total: tasks.length,
      byStatus,
      completed: completed.length,
      failed: failed.length,
      deadLetter: byStatus.DEAD_LETTER || 0,
      awaitingApproval: byStatus.APPROVAL_WAITING || 0,
      completionRate: terminal.length > 0 ? Number((completed.length / terminal.length).toFixed(3)) : null,
    },
    byPriority,
    byDepartment,
    byAgent,
    activity: activity.slice(0, 50),
  };
}

/**
 * One continuous-monitoring pass. Scans the queue for founder-relevant
 * conditions and emits notifications idempotently (once per task per
 * condition). Returns what was emitted and what was observed.
 */
function monitorOnce({ taskQueue, notifier }) {
  if (!taskQueue || !notifier) {
    return { available: false, reason: !taskQueue ? 'NO_TASK_QUEUE_CONFIGURED' : 'NO_NOTIFIER_CONFIGURED', emitted: [] };
  }
  const existing = notifier.listAll();
  const alreadyNotified = new Set(existing.map((n) => `${n.type}:${n.relatedTaskId || ''}`));
  const emitted = [];
  const emitOnce = (type, task, options) => {
    const key = `${type}:${task.id}`;
    if (alreadyNotified.has(key)) return;
    alreadyNotified.add(key);
    const note = notifier.emit(type, { ...options, relatedTaskId: task.id });
    emitted.push(note);
  };

  for (const task of taskQueue.list()) {
    if (task.status === 'DEAD_LETTER') {
      emitOnce('task_blocked', task, {
        priority: 'P1',
        title: `Task blocked: ${task.kind}`,
        body: `Task ${task.id} is in the dead-letter queue. ${task.lastError ? task.lastError.message : ''}`,
        provenance: { source: 'monitor', errorClass: task.lastError ? task.lastError.class : null },
      });
    } else if (task.status === 'APPROVAL_WAITING') {
      emitOnce('approval_required', task, {
        priority: 'P1',
        title: `Approval required: ${task.kind}`,
        body: `Task ${task.id} awaits authorised approval.`,
        provenance: { source: 'monitor' },
      });
    } else if (task.status === 'RETRYABLE' && task.nextRetryAt && new Date(task.nextRetryAt) <= new Date()) {
      emitOnce('task_retry_scheduled', task, {
        priority: 'P3',
        title: `Task retry due: ${task.kind}`,
        body: `Task ${task.id} is due for retry.`,
        provenance: { source: 'monitor' },
      });
    }
  }

  return { available: true, emitted, observed: taskQueue.summary() };
}

module.exports = { computeAnalytics, monitorOnce };
