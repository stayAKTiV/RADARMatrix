/**
 * RADARMatrix D1 Task Queue (directive: event-driven automation, Phase B)
 *
 * Asynchronous D1-backed persistence adapter for the agent task lifecycle.
 * It implements the SAME interface as task-queue.cjs (enqueue, claimNext with
 * leases, checkpoints, controlled retries, dead-letter handling, approval
 * gates, lease recovery) so the EXISTING worker.cjs runtime executes against
 * D1 without any duplicated lifecycle logic. All state-machine decisions
 * (legal transitions, error classification, retry backoff, cycle stages)
 * are delegated to the pure agent-loop.cjs module — the same module the
 * file-backed queue uses.
 *
 * Design rules (do not relax):
 *   1. Durable: every mutation is persisted before the call returns.
 *   2. Leases prevent two workers from executing the same task.
 *   3. Only TRANSIENT, RATE_LIMIT and PROVIDER_OUTAGE failures are retried.
 *   4. Task history is append-only (agent_task_events triggers).
 *   5. The queue never executes tasks and never calls a model.
 */

import loop from "../agent-loop.cjs";
import type { D1Binding } from "./d1-event-store.ts";
import { D1StoreError } from "./d1-event-store.ts";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_MS = 1000;
const DEFAULT_MAX_MS = 60000;
const DEFAULT_LEASE_MS = 30000;

interface TaskQueueOptions {
  now?: () => Date;
  random?: () => number;
  maxAttempts?: number;
  baseMs?: number;
  maxMs?: number;
  leaseMs?: number;
  /** Founder controls: when processing is paused (emergency stop), no task is claimed. */
  controls?: { isProcessingPaused: () => Promise<boolean> | boolean } | null;
}

function parseJson(value: string | null, fallback: any = null) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

/** Map an agent_tasks row to the task object shape task-queue.cjs uses. */
function rowToTask(row: Record<string, any>) {
  const task: Record<string, any> = {
    id: row.task_id,
    kind: row.kind,
    status: row.status,
    priority: row.priority,
    cycleStage: row.cycle_stage,
    projectId: row.project_id,
    departmentId: row.department_id,
    agentId: row.agent_id,
    input: parseJson(row.input_json, {}),
    collaboration: parseJson(row.collaboration_json, null),
    requiresApproval: row.requires_approval === 1,
    maxAttempts: row.max_attempts,
    attempts: row.attempts,
    nextRetryAt: row.next_retry_at,
    lease: row.lease_worker_id ? { workerId: row.lease_worker_id, expiresAt: row.lease_expires_at } : null,
    checkpoint: parseJson(row.checkpoint_json, null),
    result: parseJson(row.result_json, null),
    verification: parseJson(row.verification_json, null),
    executionLog: parseJson(row.execution_log_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.event_id) task.eventId = row.event_id;
  if (row.approval_json) task.approval = parseJson(row.approval_json, null);
  if (row.last_error_json) task.lastError = parseJson(row.last_error_json, null);
  if (row.last_transition_reason) task.lastTransitionReason = row.last_transition_reason;
  if (row.started_at) task.startedAt = row.started_at;
  if (row.completed_at) task.completedAt = row.completed_at;
  if (row.cycle_updated_at) task.cycleUpdatedAt = row.cycle_updated_at;
  // Canonical envelope (migration 0008). Rows written before 0008 simply
  // have no envelope columns populated; fall back to a minimal envelope so
  // every consumer sees the same shape.
  if (row.workspace_id !== undefined || row.idempotency_key !== undefined) {
    task.envelope = {
      workspaceId: row.workspace_id || null,
      actor: row.actor_id || null,
      contextRefs: parseJson(row.context_refs_json, []),
      specialistId: row.specialist_id || row.agent_id || null,
      model: { providerId: row.model_provider_id || null, modelId: row.model_id || null },
      permissions: parseJson(row.permissions_json, []),
      approvalState: row.approval_state || (row.requires_approval === 1 ? "PENDING" : "NOT_REQUIRED"),
      idempotencyKey: row.idempotency_key || null,
    };
  }
  if (row.contract_state) task.contractState = row.contract_state;
  return task;
}

export function createD1TaskQueue(
  db: D1Binding,
  {
    now = () => new Date(),
    random = Math.random,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseMs = DEFAULT_BASE_MS,
    maxMs = DEFAULT_MAX_MS,
    leaseMs = DEFAULT_LEASE_MS,
    controls = null,
  }: TaskQueueOptions = {},
) {
  async function all<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T[]> {
    const result = await db.prepare(sql).bind(...values).all<T>();
    return result.results;
  }
  async function first<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T | null> {
    return db.prepare(sql).bind(...values).first<T>();
  }
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await db.prepare(sql).bind(...values).run();
  }

  async function findRow(taskId: string) {
    const row = await first("SELECT * FROM agent_tasks WHERE task_id = ?", taskId);
    if (!row) throw new D1StoreError("TASK_NOT_FOUND", "Task not found", { taskId });
    return row;
  }

  /** Persist a task row and append any new execution-log entries. */
  async function persistTask(task: Record<string, any>, previousLogLength = 0) {
    const timestamp = now().toISOString();
    task.updatedAt = timestamp;
    await run(
      `UPDATE agent_tasks SET
        kind = ?, agent_id = ?, event_id = ?, project_id = ?, department_id = ?, priority = ?,
        status = ?, cycle_stage = ?, input_json = ?, collaboration_json = ?, result_json = ?,
        verification_json = ?, requires_approval = ?, approval_json = ?, attempts = ?, max_attempts = ?,
        lease_worker_id = ?, lease_expires_at = ?, next_retry_at = ?, checkpoint_json = ?,
        last_error_json = ?, last_transition_reason = ?, started_at = ?, completed_at = ?,
        cycle_updated_at = ?, execution_log_json = ?, updated_at = ?,
        workspace_id = ?, actor_id = ?, context_refs_json = ?, specialist_id = ?,
        model_provider_id = ?, model_id = ?, permissions_json = ?, approval_state = ?,
        idempotency_key = ?, contract_state = ?
       WHERE task_id = ?`,
      task.kind, task.agentId || null, task.eventId || null, task.projectId || null, task.departmentId || null,
      task.priority, task.status, task.cycleStage, JSON.stringify(task.input || {}),
      task.collaboration ? JSON.stringify(task.collaboration) : null,
      task.result !== null && task.result !== undefined ? JSON.stringify(task.result) : null,
      task.verification ? JSON.stringify(task.verification) : null,
      task.requiresApproval ? 1 : 0,
      task.approval ? JSON.stringify(task.approval) : null,
      task.attempts || 0, task.maxAttempts, task.lease?.workerId || null, task.lease?.expiresAt || null,
      task.nextRetryAt || null, task.checkpoint ? JSON.stringify(task.checkpoint) : null,
      task.lastError ? JSON.stringify(task.lastError) : null, task.lastTransitionReason || null,
      task.startedAt || null, task.completedAt || null, task.cycleUpdatedAt || null,
      JSON.stringify(task.executionLog || []), timestamp,
      task.envelope?.workspaceId || null, task.envelope?.actor || null,
      task.envelope ? JSON.stringify(task.envelope.contextRefs || []) : null,
      task.envelope?.specialistId || task.agentId || null,
      task.envelope?.model?.providerId || null, task.envelope?.model?.modelId || null,
      task.envelope ? JSON.stringify(task.envelope.permissions || []) : null,
      task.envelope?.approvalState || null, task.envelope?.idempotencyKey || null,
      task.contractState || loop.toContractTaskState(task), task.id,
    );
    const log = task.executionLog || [];
    for (let i = previousLogLength; i < log.length; i += 1) {
      const entry = log[i];
      const existing = await first(
        "SELECT task_event_id FROM agent_task_events WHERE task_id = ? AND sequence = ?",
        task.id, i,
      );
      if (!existing) {
        await run(
          "INSERT INTO agent_task_events (task_event_id, task_id, sequence, event, at, details_json) VALUES (?, ?, ?, ?, ?, ?)",
          `te_${crypto.randomUUID()}`, task.id, i, entry.event, entry.at || timestamp,
          JSON.stringify(Object.keys(entry).reduce<Record<string, unknown>>((acc, key) => {
            if (key !== "event" && key !== "at") acc[key] = entry[key];
            return acc;
          }, {})),
        );
      }
    }
  }

  /** Load a task, apply a mutation, persist. Returns the updated task. */
  async function mutateTask(taskId: string, fn: (task: Record<string, any>) => void | Record<string, any>) {
    const row = await findRow(taskId);
    const task = rowToTask(row);
    const previousLogLength = (task.executionLog || []).length;
    const result = fn(task);
    const updated = result && typeof result === "object" ? result : task;
    await persistTask(updated, previousLogLength);
    return { ...updated };
  }

  function applyTransition(task: Record<string, any>, to: string, reason?: string | null) {
    const updated = loop.transitionTask(task, to, { now: () => now().toISOString(), reason: reason || null });
    Object.keys(task).forEach((key) => delete task[key]);
    Object.assign(task, updated);
    task.executionLog = [...(task.executionLog || []), { at: now().toISOString(), event: `transition:${to}`, ...(reason ? { reason } : {}) }];
    return task;
  }

  function logEvent(task: Record<string, any>, event: string, extra: Record<string, unknown> = {}) {
    task.executionLog = [...(task.executionLog || []), { at: now().toISOString(), event, ...extra }];
  }

  const queue = {
    async list({ status = null, projectId = null, departmentId = null }: { status?: string | null; projectId?: string | null; departmentId?: string | null } = {}) {
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (status) { clauses.push("status = ?"); values.push(status); }
      if (projectId) { clauses.push("project_id = ?"); values.push(projectId); }
      if (departmentId) { clauses.push("department_id = ?"); values.push(departmentId); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = await all(`SELECT * FROM agent_tasks ${where} ORDER BY created_at`, ...values);
      return rows.map(rowToTask);
    },

    async get(id: string) {
      return rowToTask(await findRow(id));
    },

    /** Resolve an already-created task when a provider retries a delivery. */
    async getTaskIdForEvent(eventId: string): Promise<string | null> {
      const row = await first<{ task_id: string }>(
        "SELECT task_id FROM agent_tasks WHERE event_id = ? ORDER BY created_at LIMIT 1",
        eventId,
      );
      return row?.task_id || null;
    },

    /** Enqueue a new task (mirrors task-queue.cjs enqueue + loop.createTask). */
    async enqueue(input: Record<string, any>) {
      const task = loop.createTask({ ...input, maxAttempts: input.maxAttempts || maxAttempts }, {
        now: () => now().toISOString(),
        id: input.id || `task_${crypto.randomUUID()}`,
      });
      if (input.cycleStage) {
        if (!loop.CYCLE_STAGES.includes(input.cycleStage)) {
          throw new D1StoreError("INVALID_CYCLE_STAGE", `Unknown cycle stage: ${input.cycleStage}`);
        }
        task.cycleStage = input.cycleStage;
      }
      task.eventId = input.eventId || input.input?.eventReference?.eventId || null;
      // Canonical envelope idempotency (M4 domain law 2): a duplicate
      // (workspaceId, idempotencyKey) returns the existing task. The 0008
      // partial unique index is the storage-layer backstop; a concurrent
      // insert race surfaces as a unique violation and is resolved by
      // re-reading the winner instead of creating a second task.
      const idempotencyKey: string | null = task.envelope?.idempotencyKey || null;
      const workspaceId: string | null = task.envelope?.workspaceId || null;
      async function findByIdempotencyKey() {
        if (!idempotencyKey) return null;
        const row = await first(
          "SELECT * FROM agent_tasks WHERE workspace_id IS ? AND idempotency_key = ? ORDER BY created_at LIMIT 1",
          workspaceId, idempotencyKey,
        );
        return row ? { ...rowToTask(row), idempotentReplay: true } : null;
      }
      const existing = await findByIdempotencyKey();
      if (existing) return existing;
      const timestamp = now().toISOString();
      try {
        await run(
          `INSERT INTO agent_tasks (
            task_id, kind, agent_id, event_id, project_id, department_id, priority, status, cycle_stage,
            input_json, resolution_json, collaboration_json, result_json, verification_json,
            requires_approval, approval_json, attempts, max_attempts, lease_worker_id, lease_expires_at,
            next_retry_at, checkpoint_json, last_error_json, last_transition_reason, started_at,
            completed_at, cycle_updated_at, execution_log_json, created_at, updated_at,
            workspace_id, actor_id, context_refs_json, specialist_id, model_provider_id, model_id,
            permissions_json, approval_state, idempotency_key, contract_state
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          task.id, task.kind, task.agentId || null, task.eventId, task.projectId || null, task.departmentId || null,
          task.priority, task.status, task.cycleStage, JSON.stringify(task.input || {}),
          task.input?.resolution ? JSON.stringify(task.input.resolution) : null,
          task.collaboration ? JSON.stringify(task.collaboration) : null, null, null,
          task.requiresApproval ? 1 : 0, null, task.attempts, task.maxAttempts, null, null,
          null, null, null, null, null, null, null,
          JSON.stringify(task.executionLog || []), task.createdAt || timestamp, timestamp,
          workspaceId, task.envelope?.actor || null,
          JSON.stringify(task.envelope?.contextRefs || []),
          task.envelope?.specialistId || task.agentId || null,
          task.envelope?.model?.providerId || null, task.envelope?.model?.modelId || null,
          JSON.stringify(task.envelope?.permissions || []),
          task.envelope?.approvalState || null, idempotencyKey, task.contractState || null,
        );
      } catch (error: any) {
        const winner = await findByIdempotencyKey();
        if (winner) return winner;
        throw error;
      }
      for (let i = 0; i < (task.executionLog || []).length; i += 1) {
        const entry = task.executionLog[i];
        await run(
          "INSERT INTO agent_task_events (task_event_id, task_id, sequence, event, at, details_json) VALUES (?, ?, ?, ?, ?, ?)",
          `te_${crypto.randomUUID()}`, task.id, i, entry.event, entry.at || timestamp, JSON.stringify({}),
        );
      }
      return { ...task };
    },

    async advanceCycle(id: string, { workerId = null }: { workerId?: string | null } = {}) {
      return mutateTask(id, (task) => {
        if (workerId && task.lease && task.lease.workerId !== workerId) {
          throw new D1StoreError("LEASE_OWNER_MISMATCH", "Task is leased to another worker", { taskId: id });
        }
        let updated: Record<string, any>;
        try {
          updated = loop.advanceCycle(task, { now: () => now().toISOString() });
        } catch (error: any) {
          if (error.code !== "CYCLE_COMPLETE") throw error;
          updated = loop.advanceCycle({ ...task, cycleStage: "OBSERVE" }, { now: () => now().toISOString() });
          logEvent(task, "cycle:restart", { previousStage: "CONTINUE" });
        }
        Object.keys(task).forEach((key) => delete task[key]);
        Object.assign(task, updated);
        logEvent(task, `cycle:${task.cycleStage}`);
      });
    },

    /** Claim the highest-priority due task under a lease (mirrors claimNext). */
    async claimNext({ workerId, leaseMs: claimLeaseMs = leaseMs }: { workerId: string; leaseMs?: number }) {
      if (!workerId || typeof workerId !== "string") {
        throw new D1StoreError("WORKER_REQUIRED", "A workerId is required to claim a task");
      }
      // Founder emergency stop: consequential execution stays paused at the
      // persistence layer, so EVERY consumer through this adapter honours it.
      if (controls && await controls.isProcessingPaused()) return null;
      const timestamp = now();
      const due = await all(
        `SELECT * FROM agent_tasks
         WHERE status = 'QUEUED'
            OR (status = 'RETRYABLE' AND next_retry_at IS NOT NULL AND next_retry_at <= ?)
         ORDER BY created_at`,
        timestamp.toISOString(),
      );
      const sorted = due
        .map(rowToTask)
        .sort((a, b) => loop.comparePriority(a.priority, b.priority) || String(a.createdAt).localeCompare(String(b.createdAt)));
      const task = sorted[0];
      if (!task) return null;
      return mutateTask(task.id, (current) => {
        if (current.status === "RETRYABLE") applyTransition(current, "QUEUED", "retry due");
        applyTransition(current, "RUNNING", `claimed by ${workerId}`);
        current.lease = { workerId, expiresAt: new Date(timestamp.getTime() + claimLeaseMs).toISOString() };
        current.attempts = (current.attempts || 0) + 1;
        logEvent(current, "claimed", { workerId, attempt: current.attempts });
      });
    },

    async checkpoint(id: string, { workerId, data = null }: { workerId: string; data?: unknown }) {
      return mutateTask(id, (task) => {
        if (task.status !== "RUNNING") {
          throw new D1StoreError("NOT_RUNNING", `Cannot checkpoint a task in status ${task.status}`, { taskId: id });
        }
        if (task.lease && task.lease.workerId !== workerId) {
          throw new D1StoreError("LEASE_OWNER_MISMATCH", "Task is leased to another worker", { taskId: id });
        }
        task.checkpoint = { at: now().toISOString(), workerId, data: data || null };
        logEvent(task, "checkpoint", { workerId });
      });
    },

    async complete(id: string, { workerId, result = null, verification = null }: { workerId: string; result?: unknown; verification?: unknown }) {
      return mutateTask(id, (task) => {
        if (task.lease && task.lease.workerId !== workerId) {
          throw new D1StoreError("LEASE_OWNER_MISMATCH", "Task is leased to another worker", { taskId: id });
        }
        task.result = result;
        task.verification = verification;
        task.lease = null;
        applyTransition(task, "COMPLETED", "completed by worker");
      });
    },

    /** Fail a task; retry classification mirrors task-queue.cjs exactly. */
    async fail(id: string, { workerId, error, cancel = false }: { workerId: string; error: unknown; cancel?: boolean }) {
      const updated = await mutateTask(id, (task) => {
        if (task.lease && task.lease.workerId !== workerId) {
          throw new D1StoreError("LEASE_OWNER_MISMATCH", "Task is leased to another worker", { taskId: id });
        }
        task.lease = null;
        const errorClass = loop.classifyError(error);
        const message = String((error as Error)?.message || error || "unknown error");
        task.lastError = { class: errorClass, message, at: now().toISOString() };
        logEvent(task, "failed", { errorClass, message });

        if (cancel) {
          applyTransition(task, "CANCELLED", "cancelled after failure");
          return;
        }
        applyTransition(task, "FAILED", `error class ${errorClass}`);
        const attemptsLeft = task.maxAttempts - (task.attempts || 0);
        if (loop.isRetryableClass(errorClass) && attemptsLeft > 0) {
          task.nextRetryAt = loop.nextRetryAt({
            attempt: task.attempts,
            now: now().getTime(),
            baseMs,
            maxMs,
            random,
          });
          applyTransition(task, "RETRYABLE", `retry scheduled (attempt ${task.attempts}/${task.maxAttempts})`);
        } else {
          applyTransition(task, "DEAD_LETTER", attemptsLeft <= 0 ? "retry attempts exhausted" : `non-retryable error class ${errorClass}`);
        }
      });
      if (updated.status === "DEAD_LETTER") {
        await run(
          `INSERT OR IGNORE INTO agent_dead_letters (task_id, reason, failed_at, recovery_status) VALUES (?, ?, ?, 'HELD')`,
          id, updated.lastError?.message || "dead-lettered", now().toISOString(),
        );
      }
      return updated;
    },

    async cancel(id: string, { reason = null }: { reason?: string | null } = {}) {
      return mutateTask(id, (task) => {
        if (loop.isTerminal(task.status)) {
          throw new D1StoreError("TERMINAL_TASK", `Cannot cancel a task in status ${task.status}`, { taskId: id });
        }
        task.lease = null;
        applyTransition(task, "CANCELLED", reason || "cancelled");
      });
    },

    async suspend(id: string, { reason = null }: { reason?: string | null } = {}) {
      return mutateTask(id, (task) => {
        task.lease = null;
        applyTransition(task, "SUSPENDED", reason || "suspended");
      });
    },

    async resume(id: string) {
      return mutateTask(id, (task) => {
        applyTransition(task, "QUEUED", "resumed");
      });
    },

    async requestApproval(id: string, { reason = "approval required", result = null, verification = null }: { reason?: string; result?: unknown; verification?: unknown } = {}) {
      return mutateTask(id, (task) => {
        task.lease = null;
        if (result !== null) task.result = result;
        if (verification !== null) task.verification = verification;
        applyTransition(task, "APPROVAL_WAITING", reason);
      });
    },

    /** Resolve an approval gate. APPROVE finalises; REJECT cancels. */
    async resolveApproval(id: string, { decision, approverId, reason = null }: { decision: string; approverId: string; reason?: string | null }) {
      if (!approverId || typeof approverId !== "string" || !approverId.trim()) {
        throw new D1StoreError("APPROVER_REQUIRED", "An approverId is required", { taskId: id });
      }
      if (!["APPROVE", "REJECT"].includes(decision)) {
        throw new D1StoreError("INVALID_DECISION", "decision must be APPROVE or REJECT");
      }
      const row = await findRow(id);
      if (row.status !== "APPROVAL_WAITING") {
        throw new D1StoreError("NOT_AWAITING_APPROVAL", "Task is not awaiting approval", { taskId: id });
      }
      return mutateTask(id, (task) => {
        task.approval = { decision, approverId, reason: reason || null, at: now().toISOString() };
        logEvent(task, `approval:${decision}`, { approverId });
        if (decision === "APPROVE") {
          applyTransition(task, "COMPLETED", `approved by ${approverId}`);
        } else {
          applyTransition(task, "CANCELLED", `rejected by ${approverId}`);
        }
      });
    },

    /** Recover tasks whose worker lease expired (mirrors recoverExpiredLeases). */
    async recoverExpiredLeases() {
      const timestamp = now();
      const rows = await all(
        "SELECT * FROM agent_tasks WHERE status = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?",
        timestamp.toISOString(),
      );
      const recovered: string[] = [];
      for (const row of rows) {
        await mutateTask(row.task_id, (task) => {
          const previousWorker = task.lease?.workerId;
          task.lease = null;
          applyTransition(task, "FAILED", `lease expired (worker ${previousWorker})`);
          task.nextRetryAt = now().toISOString();
          applyTransition(task, "RETRYABLE", "recovered for re-claim");
        });
        recovered.push(row.task_id);
      }
      return recovered;
    },

    async deadLetters() {
      return this.list({ status: "DEAD_LETTER" });
    },

    async summary() {
      const rows = await all<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM agent_tasks GROUP BY status");
      const byStatus: Record<string, number> = {};
      let total = 0;
      for (const row of rows) {
        byStatus[row.status] = Number(row.count);
        total += Number(row.count);
      }
      return { total, byStatus };
    },
  };

  return queue;
}
