'use strict';

/**
 * RADARMatrix Durable Task Queue (RADAR_AGENT_LOOP, Phase 1)
 *
 * A durable, file-backed task queue for agent work. Tasks move through the
 * agent-loop state machine; the queue provides persistence, worker leases,
 * checkpoints, controlled retries and a dead-letter queue.
 *
 * Design rules (deliberate, do not relax):
 *   1. DURABLE. Every mutation is persisted to disk with an atomic write
 *      (temp file + rename) before the call returns. A process restart never
 *      loses an acknowledged task.
 *   2. LEASES. A claimed task carries a lease {workerId, expiresAt}. Two
 *      workers cannot claim the same task while the lease is valid. Expired
 *      leases are recovered back to QUEUED by the scheduler.
 *   3. CONTROLLED RETRY. Only TRANSIENT, RATE_LIMIT and PROVIDER_OUTAGE
 *      failures are retried, with exponential backoff and jitter. Permanent,
 *      authentication, permission, invalid-input and approval failures are
 *      never retried. Exhausted retries move to DEAD_LETTER, never disappear.
 *   4. CHECKPOINTS. Workers persist progress so interrupted tasks resume from
 *      a valid checkpoint rather than starting over.
 *   5. NO EXECUTION. The queue never executes tasks and never calls a model.
 *      Execution belongs to the worker runtime.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const loop = require('./agent-loop.cjs');

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_MS = 1000;
const DEFAULT_MAX_MS = 60000;
const DEFAULT_LEASE_MS = 30000;

class TaskQueueError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TaskQueueError';
    this.code = code;
    Object.assign(this, details);
  }
}

function createTaskQueue({
  filePath,
  now = () => new Date(),
  random = Math.random,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  baseMs = DEFAULT_BASE_MS,
  maxMs = DEFAULT_MAX_MS,
  leaseMs = DEFAULT_LEASE_MS,
} = {}) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TaskQueueError('INVALID_PATH', 'A queue filePath is required');
  }
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) return { tasks: [] };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || !Array.isArray(parsed.tasks)) {
      throw new TaskQueueError('CORRUPT_QUEUE', `Queue file is malformed: ${path}`);
    }
    return parsed;
  }

  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  function mutate(fn) {
    const state = load();
    const result = fn(state);
    persist(state);
    return result;
  }

  function findTask(state, id) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) throw new TaskQueueError('TASK_NOT_FOUND', 'Task not found', { taskId: id });
    return task;
  }

  function log(task, event, extra = {}) {
    task.executionLog = [...(task.executionLog || []), { at: now().toISOString(), event, ...extra }];
  }

  function applyTransition(task, to, reason) {
    const updated = loop.transitionTask(task, to, { now: () => now().toISOString(), reason });
    Object.keys(task).forEach((key) => delete task[key]);
    Object.assign(task, updated);
    log(task, `transition:${to}`, reason ? { reason } : {});
    return task;
  }

  return {
    filePath: path,

    /** List tasks, optionally filtered by status, project or department. */
    list({ status = null, projectId = null, departmentId = null } = {}) {
      const { tasks } = load();
      return tasks
        .filter((t) => !status || t.status === status)
        .filter((t) => !projectId || t.projectId === projectId)
        .filter((t) => !departmentId || t.departmentId === departmentId)
        .map((t) => ({ ...t }));
    },

    get(id) {
      return { ...findTask(load(), id) };
    },

    /** Enqueue a new task. Returns the persisted task. */
    enqueue(input) {
      const task = loop.createTask({ ...input, maxAttempts: input.maxAttempts || maxAttempts }, {
        now: () => now().toISOString(),
        id: input.id || `task_${randomUUID()}`,
      });
      if (input.cycleStage) {
        if (!loop.CYCLE_STAGES.includes(input.cycleStage)) {
          throw new TaskQueueError('INVALID_CYCLE_STAGE', `Unknown cycle stage: ${input.cycleStage}`);
        }
        task.cycleStage = input.cycleStage;
      }
      if (input.eventId) task.eventId = input.eventId;
      if (input.workforceDepartmentId) task.workforceDepartmentId = input.workforceDepartmentId;
      // Canonical envelope idempotency (M4 domain law 2): a duplicate
      // (workspaceId, idempotencyKey) returns the existing task instead of
      // creating a second record. Enforced inside the same mutate/persist
      // boundary so check-and-insert is atomic for this single-writer store.
      let result = null;
      mutate((state) => {
        const key = task.envelope && task.envelope.idempotencyKey;
        const workspaceId = task.envelope && task.envelope.workspaceId;
        if (key) {
          const existing = state.tasks.find(
            (t) => t.envelope && t.envelope.idempotencyKey === key && t.envelope.workspaceId === workspaceId,
          );
          if (existing) {
            result = { ...existing, idempotentReplay: true };
            return;
          }
        }
        state.tasks.push(task);
        result = { ...task };
      });
      return result;
    },

    /**
     * Advance the operating cycle one stage forward, recording the stage in
     * the execution log. Reaching CONTINUE ends the cycle; the next advance
     * honestly starts a new cycle at OBSERVE → UNDERSTAND.
     */
    advanceCycle(id, { workerId = null } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        if (workerId && task.lease && task.lease.workerId !== workerId) {
          throw new TaskQueueError('LEASE_OWNER_MISMATCH', 'Task is leased to another worker', { taskId: id });
        }
        let updated;
        try {
          updated = loop.advanceCycle(task, { now: () => now().toISOString() });
        } catch (error) {
          if (error.code !== 'CYCLE_COMPLETE') throw error;
          // A new operating cycle begins after CONTINUE.
          updated = loop.advanceCycle({ ...task, cycleStage: 'OBSERVE' }, { now: () => now().toISOString() });
          log(task, 'cycle:restart', { previousStage: 'CONTINUE' });
        }
        Object.keys(task).forEach((key) => delete task[key]);
        Object.assign(task, updated);
        log(task, `cycle:${updated.cycleStage}`);
        return { ...task };
      });
    },

    /**
     * Claim the highest-priority due task for a worker. Due means QUEUED, or
     * RETRYABLE whose nextRetryAt has passed. The task gets a lease; a second
     * worker cannot claim it until the lease expires. Returns null when no
     * task is due.
     */
    claimNext({ workerId, leaseMs: claimLeaseMs = leaseMs, skipRequiresApproval = false } = {}) {
      if (!workerId || typeof workerId !== 'string') {
        throw new TaskQueueError('WORKER_REQUIRED', 'A workerId is required to claim a task');
      }
      return mutate((state) => {
        const timestamp = now();
        const due = state.tasks
          .filter((t) => t.status === 'QUEUED'
            || (t.status === 'RETRYABLE' && t.nextRetryAt && new Date(t.nextRetryAt) <= timestamp))
          .filter((t) => !skipRequiresApproval || t.requiresApproval !== true)
          .sort((a, b) => loop.comparePriority(a.priority, b.priority) || a.createdAt.localeCompare(b.createdAt));
        const task = due[0];
        if (!task) return null;
        // A due retry re-enters QUEUED before being claimed, keeping every
        // transition legal in the agent-loop state machine.
        if (task.status === 'RETRYABLE') applyTransition(task, 'QUEUED', 'retry due');
        applyTransition(task, 'RUNNING', `claimed by ${workerId}`);
        task.lease = { workerId, expiresAt: new Date(timestamp.getTime() + claimLeaseMs).toISOString() };
        task.attempts = (task.attempts || 0) + 1;
        log(task, 'claimed', { workerId, attempt: task.attempts });
        return { ...task };
      });
    },

    /** Persist worker progress so an interrupted task resumes from a checkpoint. */
    checkpoint(id, { workerId, data }) {
      return mutate((state) => {
        const task = findTask(state, id);
        if (task.status !== 'RUNNING') {
          throw new TaskQueueError('NOT_RUNNING', `Cannot checkpoint a task in status ${task.status}`, { taskId: id });
        }
        if (task.lease && task.lease.workerId !== workerId) {
          throw new TaskQueueError('LEASE_OWNER_MISMATCH', 'Task is leased to another worker', { taskId: id });
        }
        task.checkpoint = { at: now().toISOString(), workerId, data: data || null };
        log(task, 'checkpoint', { workerId });
        return { ...task };
      });
    },

    /** Complete a running task with a result and verification record. */
    complete(id, { workerId, result = null, verification = null } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        if (task.lease && task.lease.workerId !== workerId) {
          throw new TaskQueueError('LEASE_OWNER_MISMATCH', 'Task is leased to another worker', { taskId: id });
        }
        task.result = result;
        task.verification = verification;
        task.lease = null;
        applyTransition(task, 'COMPLETED', 'completed by worker');
        return { ...task };
      });
    },

    /**
     * Fail a running task. The error is classified: retryable classes go to
     * RETRYABLE with a scheduled nextRetryAt; other classes and exhausted
     * attempts go to DEAD_LETTER (or CANCELLED when explicitly requested).
     */
    fail(id, { workerId, error, cancel = false } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        if (task.lease && task.lease.workerId !== workerId) {
          throw new TaskQueueError('LEASE_OWNER_MISMATCH', 'Task is leased to another worker', { taskId: id });
        }
        task.lease = null;
        const errorClass = loop.classifyError(error);
        const message = String((error && error.message) || error || 'unknown error');
        task.lastError = { class: errorClass, message, at: now().toISOString() };
        log(task, 'failed', { errorClass, message });

        if (cancel) {
          applyTransition(task, 'CANCELLED', 'cancelled after failure');
          return { ...task };
        }
        applyTransition(task, 'FAILED', `error class ${errorClass}`);
        const attemptsLeft = task.maxAttempts - (task.attempts || 0);
        if (loop.isRetryableClass(errorClass) && attemptsLeft > 0) {
          task.nextRetryAt = loop.nextRetryAt({
            attempt: task.attempts,
            now: now().getTime(),
            baseMs,
            maxMs,
            random,
          });
          applyTransition(task, 'RETRYABLE', `retry scheduled (attempt ${task.attempts}/${task.maxAttempts})`);
        } else {
          applyTransition(task, 'DEAD_LETTER', attemptsLeft <= 0 ? 'retry attempts exhausted' : `non-retryable error class ${errorClass}`);
        }
        return { ...task };
      });
    },

    /**
     * Founder approval for a queued high-impact task. The task is released
     * for execution (requiresApproval cleared) and the approval is recorded.
     * Only a QUEUED task can be granted; an already-running or terminal task
     * is refused.
     */
    grantApproval(id, { approverId, note = null } = {}) {
      if (!approverId || typeof approverId !== 'string' || !approverId.trim()) {
        throw new TaskQueueError('APPROVER_REQUIRED', 'An approverId is required', { taskId: id });
      }
      return mutate((state) => {
        const task = findTask(state, id);
        if (task.status !== 'QUEUED') {
          throw new TaskQueueError('NOT_QUEUED', `Cannot grant approval to a task in status ${task.status}`, { taskId: id });
        }
        if (task.requiresApproval !== true) {
          throw new TaskQueueError('APPROVAL_NOT_REQUIRED', 'Task does not require approval', { taskId: id });
        }
        task.requiresApproval = false;
        task.approval = { decision: 'APPROVE', approverId, reason: note || null, at: now().toISOString() };
        log(task, 'approval:APPROVE', { approverId });
        return { ...task };
      });
    },

    cancel(id, { reason = null } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        if (loop.isTerminal(task.status)) {
          throw new TaskQueueError('TERMINAL_TASK', `Cannot cancel a task in status ${task.status}`, { taskId: id });
        }
        task.lease = null;
        applyTransition(task, 'CANCELLED', reason || 'cancelled');
        return { ...task };
      });
    },

    suspend(id, { reason = null } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        task.lease = null;
        applyTransition(task, 'SUSPENDED', reason || 'suspended');
        return { ...task };
      });
    },

    resume(id) {
      return mutate((state) => {
        const task = findTask(state, id);
        applyTransition(task, 'QUEUED', 'resumed');
        return { ...task };
      });
    },

    /** Move a task to APPROVAL_WAITING, optionally recording the pending result for the approver to inspect. */
    requestApproval(id, { reason = 'approval required', result = null, verification = null } = {}) {
      return mutate((state) => {
        const task = findTask(state, id);
        task.lease = null;
        if (result !== null) task.result = result;
        if (verification !== null) task.verification = verification;
        applyTransition(task, 'APPROVAL_WAITING', reason);
        return { ...task };
      });
    },

    /** Resolve an approval gate. APPROVE finalises the recorded result; REJECT cancels. */
    resolveApproval(id, { decision, approverId, reason = null } = {}) {
      if (!approverId || typeof approverId !== 'string' || !approverId.trim()) {
        throw new TaskQueueError('APPROVER_REQUIRED', 'An approverId is required', { taskId: id });
      }
      if (!['APPROVE', 'REJECT'].includes(decision)) {
        throw new TaskQueueError('INVALID_DECISION', 'decision must be APPROVE or REJECT');
      }
      return mutate((state) => {
        const task = findTask(state, id);
        if (task.status !== 'APPROVAL_WAITING') {
          throw new TaskQueueError('NOT_AWAITING_APPROVAL', 'Task is not awaiting approval', { taskId: id });
        }
        task.approval = { decision, approverId, reason: reason || null, at: now().toISOString() };
        log(task, `approval:${decision}`, { approverId });
        if (decision === 'APPROVE') {
          applyTransition(task, 'COMPLETED', `approved by ${approverId}`);
        } else {
          applyTransition(task, 'CANCELLED', `rejected by ${approverId}`);
        }
        return { ...task };
      });
    },

    /**
     * Recover tasks whose worker lease expired. They return to QUEUED so
     * another worker can resume from the last checkpoint. Returns recovered
     * task ids. Safe to call on every scheduler tick.
     */
    recoverExpiredLeases() {
      const recovered = [];
      mutate((state) => {
        const timestamp = now();
        for (const task of state.tasks) {
          if (task.status === 'RUNNING' && task.lease && new Date(task.lease.expiresAt) <= timestamp) {
            const previousWorker = task.lease.workerId;
            task.lease = null;
            // RUNNING → FAILED → RETRYABLE is the legal recovery path; a
            // recovered task is retried from its checkpoint, never duplicated.
            applyTransition(task, 'FAILED', `lease expired (worker ${previousWorker})`);
            task.nextRetryAt = now().toISOString();
            applyTransition(task, 'RETRYABLE', 'recovered for re-claim');
            recovered.push(task.id);
          }
        }
      });
      return recovered;
    },

    /** Dead-letter inspection: tasks isolated after repeated or permanent failure. */
    deadLetters() {
      return this.list({ status: 'DEAD_LETTER' });
    },

    /** Summary counts for dashboards and tests. */
    summary() {
      const { tasks } = load();
      const counts = {};
      for (const task of tasks) counts[task.status] = (counts[task.status] || 0) + 1;
      return { total: tasks.length, byStatus: counts };
    },
  };
}

module.exports = {
  TaskQueueError,
  createTaskQueue,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_BASE_MS,
  DEFAULT_MAX_MS,
  DEFAULT_LEASE_MS,
};
