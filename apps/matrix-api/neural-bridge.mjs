/**
 * RADARMatrix Neural Bridge — Matrix control plane for the Freebuff adapter.
 *
 * Matrix stays the authority:
 *   - Task identity (task_id) is generated and owned here; the durable task
 *     queue (runtime/task-queue.cjs) is reused for persistence, leases,
 *     controlled retries and restart recovery. No second queue is created.
 *   - Approval, permission scope, agent identity and workspace isolation are
 *     enforced before the adapter is called.
 *   - Every provider event, artifact and receipt is recorded on the canonical
 *     task and returned through the same task record the Matrix Console reads.
 *   - Nothing is fabricated: a task is COMPLETED only when the adapter
 *     returned ok:true with a real provider receipt.
 */

import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  TASK_CONTRACT_VERSION,
  TaskContractError,
  appendArtifactReference,
  appendTaskEvent,
  createCanonicalTask,
  setTaskStatus,
  validateCanonicalTask,
} from './providers/task-contract.mjs';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../mcp-server/src/runtime/task-queue.cjs');

export const NEURAL_BRIDGE_VERSION = '1.0.0';
const TASK_KIND = 'freebuff.execute';

/** Descriptions that imply a consequential action always need founder approval. */
const CONSEQUENTIAL_PATTERN = /\b(deploy|publish|delete|remove|merge|push|send|email|post|tweet|credential|credentials|secret|secrets|rotate|revoke|payment|pay|transfer)\b/i;

export class NeuralBridgeError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'NeuralBridgeError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function idempotencyKeyFor(input) {
  if (typeof input.idempotency_key === 'string' && input.idempotency_key.trim()) {
    return `key:${input.idempotency_key.trim().slice(0, 200)}`;
  }
  if (typeof input.task_id === 'string' && input.task_id.trim()) {
    return `task:${input.task_id.trim()}`;
  }
  return `hash:${createHash('sha256').update([
    String(input.workspace_id || ''),
    String(input.agent_id || ''),
    String(input.task_description || ''),
    typeof input.context_reference === 'string' ? input.context_reference : JSON.stringify(input.context_reference || null),
  ].join('|')).digest('hex')}`;
}

function loadKnownAgents(agentRegistryPath) {
  if (!agentRegistryPath || !existsSync(agentRegistryPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(agentRegistryPath, 'utf8'));
    const ids = new Set((parsed.agents || []).map((a) => a.id).filter((id) => typeof id === 'string'));
    return ids.size ? ids : null;
  } catch {
    return null;
  }
}

export function createNeuralBridge({
  env = process.env,
  adapter,
  dataDir,
  agentRegistryPath = null,
  workerId = 'matrix-api-freebuff-bridge',
  now = () => new Date(),
} = {}) {
  if (!adapter) throw new NeuralBridgeError('ADAPTER_REQUIRED', 'A Freebuff adapter is required', 500);
  if (!dataDir) throw new NeuralBridgeError('DATA_DIR_REQUIRED', 'A bridge data directory is required', 500);
  const root = resolve(dataDir);
  const artifactRoot = resolve(root, 'artifacts');
  const queue = createTaskQueue({
    filePath: resolve(root, 'tasks.json'),
    leaseMs: Number(env.RADARMATRIX_NEURAL_BRIDGE_LEASE_MS || 15 * 60 * 1000),
    maxAttempts: 1,
    now,
  });
  mkdirSync(artifactRoot, { recursive: true });

  let activeRun = null;

  function canonicalFrom(task) {
    return task?.checkpoint?.data?.canonical || task?.input?.canonical || null;
  }

  function approvalStateFor(task, canonical) {
    if (task.approval?.decision === 'APPROVE') return 'approved';
    if (task.approval?.decision === 'REJECT') return 'rejected';
    if (task.requiresApproval === true) return 'pending';
    return canonical?.approval_state === 'pending' ? 'pending' : 'not_required';
  }

  function view(task) {
    const canonical = canonicalFrom(task);
    if (!canonical) return null;
    const approvalState = approvalStateFor(task, canonical);
    const current = {
      ...canonical,
      approval_state: approvalState,
      execution_status: task.status,
      last_error: task.lastError || null,
      attempts: task.attempts || 0,
      lease: task.lease ? { workerId: task.lease.workerId, expiresAt: task.lease.expiresAt } : null,
      lifecycle_log: task.executionLog || [],
      created_at: task.createdAt || canonical.created_at,
      updated_at: task.updatedAt || canonical.updated_at,
    };
    if (task.status === 'FAILED' || task.status === 'DEAD_LETTER' || task.status === 'CANCELLED') {
      if (task.lastError?.message && canonical.verification_result?.passed !== false && task.status !== 'CANCELLED') {
        current.verification_result = {
          passed: false,
          checks: [{ check: 'execution_completed', passed: false, detail: task.lastError.message }],
          verifiedBy: 'neural-bridge',
          verifiedAt: task.lastError.at || now().toISOString(),
        };
      }
    }
    current.failure = task.status === 'FAILED' || task.status === 'DEAD_LETTER' || task.status === 'CANCELLED'
      ? { message: task.lastError?.message || task.lastTransitionReason || 'Task did not complete', at: task.lastError?.at || task.updatedAt || null }
      : null;
    return current;
  }

  function requireTask(taskId) {
    try {
      return queue.get(taskId);
    } catch {
      throw new NeuralBridgeError('TASK_NOT_FOUND', `No task with id ${taskId}`, 404);
    }
  }

  /** Submit one canonical task. Duplicate submissions return the same task. */
  function submit(input, { run = false } = {}) {
    const knownAgents = loadKnownAgents(agentRegistryPath);
    if (knownAgents && input && input.agent_id && !knownAgents.has(input.agent_id)) {
      throw new NeuralBridgeError('UNKNOWN_AGENT', `Agent is not in the registered agent registry: ${input.agent_id}`, 400);
    }
    const idempotencyKey = idempotencyKeyFor(input || {});
    const existing = queue.list().find((t) => t.kind === TASK_KIND && t.input?.idempotencyKey === idempotencyKey);
    if (existing) {
      return { task: view(existing), duplicate: true };
    }

    let canonical;
    try {
      canonical = createCanonicalTask(input || {}, { now });
    } catch (error) {
      if (error instanceof TaskContractError) throw new NeuralBridgeError(error.code, error.message, error.status);
      throw error;
    }
    const needsApproval = canonical.permission_scope !== 'read_only' || CONSEQUENTIAL_PATTERN.test(canonical.task_description);
    canonical.approval_state = needsApproval ? 'pending' : 'not_required';
    appendTaskEvent(canonical, 'task.accepted', { workspace_id: canonical.workspace_id, permission_scope: canonical.permission_scope }, { now });
    appendTaskEvent(canonical, 'agent.selected', { agent_id: canonical.agent_id, execution_provider: canonical.execution_provider }, { now });
    if (needsApproval) {
      appendTaskEvent(canonical, 'approval.requested', {
        reason: canonical.permission_scope !== 'read_only' ? `permission_scope ${canonical.permission_scope} requires founder approval` : 'description implies a consequential action',
      }, { now });
    }
    validateCanonicalTask(canonical);

    const queueTask = queue.enqueue({
      id: canonical.task_id,
      kind: TASK_KIND,
      agentId: canonical.agent_id,
      projectId: canonical.workspace_id,
      priority: input.priority || 'P2',
      requiresApproval: needsApproval,
      maxAttempts: 1,
      input: { idempotencyKey, canonical },
    });
    if (run && !needsApproval) kick();
    return { task: view(queueTask), duplicate: false };
  }

  function list({ limit = 50 } = {}) {
    return queue.list()
      .filter((t) => t.kind === TASK_KIND)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit)
      .map(view)
      .filter(Boolean);
  }

  function get(taskId) {
    return view(requireTask(taskId));
  }

  function artifacts(taskId) {
    const task = requireTask(taskId);
    const canonical = canonicalFrom(task) || {};
    return { task_id: task.id, artifact_references: canonical.artifact_references || [] };
  }

  function readArtifact(taskId, name) {
    requireTask(taskId);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(String(name || ''))) {
      throw new NeuralBridgeError('INVALID_ARTIFACT_NAME', 'Artifact name is not permitted', 400);
    }
    const file = resolve(artifactRoot, taskId, name);
    const base = resolve(artifactRoot, taskId);
    if (!file.startsWith(`${base}/`) || !existsSync(file)) {
      throw new NeuralBridgeError('ARTIFACT_NOT_FOUND', `No artifact named ${name} for task ${taskId}`, 404);
    }
    const content = readFileSync(file, 'utf8');
    return { task_id: taskId, name, bytes: Buffer.byteLength(content, 'utf8'), content };
  }

  async function persistCanonical(taskId, canonical, workerIdUsed) {
    canonical.updated_at = now().toISOString();
    queue.checkpoint(taskId, { workerId: workerIdUsed, data: { canonical } });
  }

  async function executeClaimed(task) {
    const canonical = JSON.parse(JSON.stringify(canonicalFrom(task)));
    if (!canonical) throw new NeuralBridgeError('CANONICAL_TASK_MISSING', `Task ${task.id} has no canonical record`, 500);
    setTaskStatus(canonical, 'RUNNING', { now });
    await persistCanonical(task.id, canonical, workerId);

    const record = (type, data = {}) => {
      appendTaskEvent(canonical, type, data, { now });
      queue.checkpoint(task.id, { workerId, data: { canonical } });
    };

    let result;
    try {
      result = await adapter.dispatch(canonical, {
        onEvent: (eventType, data) => record(eventType, data),
      });
    } catch (error) {
      const code = error?.code || 'FREEBUFF_DISPATCH_FAILED';
      const message = error?.message || 'Freebuff dispatch failed';
      record('execution.failed', { code, message: String(message).slice(0, 800) });
      canonical.verification_result = {
        passed: false,
        checks: [
          { check: 'provider_configured', passed: adapter.configured === true },
          { check: 'execution_completed', passed: false, detail: code },
          { check: 'artifacts_collected', passed: false },
        ],
        outputTrust: 'PROVIDER_ERROR',
        verifiedBy: 'neural-bridge',
        verifiedAt: now().toISOString(),
      };
      await persistCanonical(task.id, canonical, workerId);
      const wrapped = new Error(message);
      wrapped.code = code;
      throw wrapped;
    }

    const receipt = result.receipt;
    if (result.ok !== true) {
      record('execution.failed', { code: receipt.error_code || 'FREEBUFF_RUN_FAILED', message: receipt.error_message || 'Freebuff run failed' });
      canonical.verification_result = {
        passed: false,
        checks: [
          { check: 'provider_configured', passed: true },
          { check: 'provider_event_received', passed: receipt.provider_event_count > 0 },
          { check: 'execution_completed', passed: false, detail: receipt.error_code || 'FREEBUFF_RUN_FAILED' },
          { check: 'artifacts_collected', passed: false },
        ],
        outputTrust: 'PROVIDER_REPORTED_FAILURE',
        verifiedBy: 'neural-bridge',
        verifiedAt: now().toISOString(),
        receipt,
      };
      await persistCanonical(task.id, canonical, workerId);
      const wrapped = new Error(receipt.error_message || 'Freebuff run failed');
      wrapped.code = receipt.error_code || 'FREEBUFF_RUN_FAILED';
      throw wrapped;
    }

    const filesChanged = Array.isArray(result.filesChanged) ? result.filesChanged : [];
    if (filesChanged.length) record('files.changed', { files: filesChanged.slice(0, 200) });

    let collected = [];
    try {
      collected = await adapter.collectArtifacts(canonical, { outputText: result.outputText || '' });
    } catch { collected = []; }
    const taskArtifactDir = resolve(artifactRoot, task.id);
    mkdirSync(taskArtifactDir, { recursive: true });
    for (const artifact of collected) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(artifact.name)) continue;
      writeFileSync(resolve(taskArtifactDir, artifact.name), artifact.content, 'utf8');
      const reference = appendArtifactReference(canonical, {
        name: artifact.name,
        kind: artifact.kind,
        bytes: artifact.bytes,
        sha256: artifact.sha256,
      }, { now });
      record('artifact.stored', { artifact_id: reference.artifact_id, name: reference.name, bytes: reference.bytes });
    }

    const readOnlyRespected = canonical.permission_scope !== 'read_only' || filesChanged.length === 0;
    const checks = [
      { check: 'provider_configured', passed: adapter.configured === true },
      { check: 'provider_event_received', passed: receipt.provider_event_count > 0 },
      { check: 'execution_completed', passed: receipt.ok === true },
      { check: 'artifacts_collected', passed: canonical.artifact_references.length > 0 },
      { check: 'read_only_scope_respected', passed: readOnlyRespected, detail: readOnlyRespected ? null : `${filesChanged.length} file(s) changed during a read_only task` },
    ];
    const passed = checks.every((c) => c.passed);
    canonical.verification_result = {
      passed,
      checks,
      outputTrust: 'UNVERIFIED_MODEL_OUTPUT',
      providerReceiptId: receipt.receipt_id,
      verifiedBy: 'neural-bridge',
      verifiedAt: now().toISOString(),
      receipt,
    };
    record('verification.reported', { passed, checks: checks.map((c) => ({ check: c.check, passed: c.passed })) });
    record('execution.completed', { receipt_id: receipt.receipt_id, latency_ms: receipt.latency_ms, ok: passed });

    queue.complete(task.id, {
      workerId,
      result: {
        summary: String(result.outputText || '').slice(0, 4000),
        receipt,
        files_changed: filesChanged,
        artifact_references: canonical.artifact_references,
        verification_result: canonical.verification_result,
      },
      verification: {
        passed,
        checks,
        verifiedBy: 'neural-bridge',
        verifiedAt: canonical.verification_result.verifiedAt,
        outputTrust: 'UNVERIFIED_MODEL_OUTPUT',
        providerReceiptId: receipt.receipt_id,
      },
    });
    return { taskId: task.id, outcome: 'completed', verification: canonical.verification_result };
  }

  async function runOnce() {
    const task = queue.claimNext({ workerId, skipRequiresApproval: true });
    if (!task) return { ran: false, reason: 'no_due_task' };
    try {
      const report = await executeClaimed(task);
      return { ran: true, ...report };
    } catch (error) {
      const failed = queue.fail(task.id, { workerId, error });
      return { ran: true, taskId: task.id, outcome: 'failed', status: failed.status, error: { code: error.code || 'FAILED', message: error.message } };
    }
  }

  async function runUntilIdle({ maxCycles = 20 } = {}) {
    const reports = [];
    for (let i = 0; i < maxCycles; i += 1) {
      const report = await runOnce();
      if (!report.ran) break;
      reports.push(report);
    }
    return reports;
  }

  function kick() {
    if (!activeRun) {
      activeRun = runUntilIdle().finally(() => { activeRun = null; });
    }
    return activeRun;
  }

  async function idle() {
    if (activeRun) await activeRun;
    return { reports: await kick() };
  }

  function approve(taskId) {
    const task = requireTask(taskId);
    if (task.requiresApproval !== true) {
      throw new NeuralBridgeError('APPROVAL_NOT_REQUIRED', 'Task does not require approval', 409);
    }
    if (task.status !== 'QUEUED') {
      throw new NeuralBridgeError('NOT_QUEUED', `Task is ${task.status}; only a QUEUED task can be approved`, 409);
    }
    queue.grantApproval(taskId, { approverId: 'founder', note: 'approved in Matrix Console' });
    return view(requireTask(taskId));
  }

  function reject(taskId, { reason = 'rejected by founder' } = {}) {
    const task = requireTask(taskId);
    if (task.status !== 'QUEUED') {
      throw new NeuralBridgeError('NOT_QUEUED', `Task is ${task.status}; only a QUEUED task can be rejected`, 409);
    }
    queue.cancel(taskId, { reason });
    return view(requireTask(taskId));
  }

  function cancel(taskId) {
    const task = requireTask(taskId);
    const adapterResult = adapter.cancel(taskId);
    if (task.status === 'QUEUED' || task.status === 'RETRYABLE' || task.status === 'SUSPENDED') {
      queue.cancel(taskId, { reason: 'cancelled by founder' });
    }
    return { task: view(requireTask(taskId)), adapter: adapterResult };
  }

  function retry(taskId) {
    const task = requireTask(taskId);
    if (task.status !== 'RETRYABLE' && task.status !== 'SUSPENDED') {
      throw new NeuralBridgeError('RETRY_NOT_AVAILABLE', `Task is ${task.status}. Retry is available only for RETRYABLE or SUSPENDED tasks.`, 409);
    }
    queue.resume(taskId);
    return view(requireTask(taskId));
  }

  function recover() {
    const recoveredTaskIds = queue.recoverExpiredLeases();
    return { recoveredTaskIds, resumeMode: 'requeue_from_start' };
  }

  function status() {
    return {
      bridgeVersion: NEURAL_BRIDGE_VERSION,
      contractVersion: TASK_CONTRACT_VERSION,
      workerId,
      adapter: adapter.status(),
      queue: queue.summary(),
      capabilities: {
        canonical_task_contract: true,
        durable_queue: true,
        durable_mid_run_resume: false,
        resume_mode: 'requeue_from_start',
        resume_note: 'An interrupted provider run is recovered from its expired lease and re-dispatched from the start. Mid-run conversation state is not persisted across worker restarts.',
        approval_gate: true,
        idempotent_submission: true,
        cancellation: true,
        timeout: true,
        artifacts: true,
      },
      at: now().toISOString(),
    };
  }

  return { root, artifactRoot, queue, submit, list, get, artifacts, readArtifact, approve, reject, cancel, retry, recover, runOnce, runUntilIdle, kick, idle, status, workerId };
}
