/**
 * RADARMatrix Neural Bridge — canonical task contract (v1).
 *
 * RADARMatrix is the single owner of task identity and lifecycle. The
 * execution provider (Freebuff) never creates its own task identity: it
 * receives a copy of this contract and returns events and a receipt that are
 * applied to the Matrix-owned record.
 *
 * Required fields (contract v1):
 *   task_id, workspace_id, agent_id, execution_provider, task_description,
 *   context_reference, permission_scope, approval_state, execution_status,
 *   event_sequence, artifact_references, verification_result
 */

import { randomUUID } from 'node:crypto';

export const TASK_CONTRACT_VERSION = 1;

export const EXECUTION_PROVIDERS = Object.freeze(['freebuff']);

export const PERMISSION_SCOPES = Object.freeze(['read_only', 'test_branch_write']);

export const APPROVAL_STATES = Object.freeze(['not_required', 'pending', 'approved', 'rejected']);

export const EXECUTION_STATUSES = Object.freeze([
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'SUSPENDED',
  'APPROVAL_WAITING',
  'RETRYABLE',
  'DEAD_LETTER',
]);

export const EVENT_TYPES = Object.freeze([
  'task.accepted',
  'agent.selected',
  'execution.started',
  'progress.message',
  'progress.tool_call',
  'progress.tool_result',
  'progress.step_finished',
  'files.changed',
  'artifact.stored',
  'execution.completed',
  'execution.failed',
  'execution.cancelled',
  'approval.requested',
  'approval.approved',
  'approval.rejected',
  'verification.reported',
]);

export class TaskContractError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'TaskContractError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function requireString(value, field, maxLength = 8000) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TaskContractError('INVALID_TASK', `${field} must be a non-empty string`);
  }
  if (value.length > maxLength) {
    throw new TaskContractError('INVALID_TASK', `${field} exceeds ${maxLength} characters`);
  }
  return value.trim();
}

function normalizeWorkspaceId(value) {
  const id = requireString(value, 'workspace_id', 120);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(id)) {
    throw new TaskContractError('INVALID_WORKSPACE', 'workspace_id must be a simple identifier');
  }
  return id;
}

function normalizeContextReference(value) {
  if (value === undefined || value === null || value === '') return { kind: 'none', value: null };
  if (typeof value === 'string') return { kind: 'text', value: value.slice(0, 2000) };
  if (typeof value === 'object' && !Array.isArray(value)) {
    return { kind: typeof value.kind === 'string' ? value.kind.slice(0, 40) : 'object', value: JSON.parse(JSON.stringify(value)) };
  }
  throw new TaskContractError('INVALID_CONTEXT_REFERENCE', 'context_reference must be a string, object or empty');
}

/**
 * Build a canonical Matrix-owned task in QUEUED state.
 * The caller may supply task_id; when absent Matrix generates it.
 */
export function createCanonicalTask(input, { now = () => new Date(), id = null } = {}) {
  if (!input || typeof input !== 'object') {
    throw new TaskContractError('INVALID_TASK', 'Task input must be an object');
  }
  const provider = input.execution_provider || 'freebuff';
  if (!EXECUTION_PROVIDERS.includes(provider)) {
    throw new TaskContractError('UNKNOWN_PROVIDER', `Unsupported execution_provider: ${provider}`);
  }
  const permissionScope = input.permission_scope || 'read_only';
  if (!PERMISSION_SCOPES.includes(permissionScope)) {
    throw new TaskContractError('INVALID_PERMISSION_SCOPE', `Unsupported permission_scope: ${permissionScope}`);
  }
  const taskId = id || input.task_id || `task_${randomUUID()}`;
  if (typeof taskId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(taskId)) {
    throw new TaskContractError('INVALID_TASK_ID', 'task_id has an unsupported format');
  }
  const timestamp = now().toISOString();
  return {
    contract_version: TASK_CONTRACT_VERSION,
    task_id: taskId,
    workspace_id: normalizeWorkspaceId(input.workspace_id),
    agent_id: requireString(input.agent_id, 'agent_id', 120),
    execution_provider: provider,
    task_description: requireString(input.task_description, 'task_description', 8000),
    context_reference: normalizeContextReference(input.context_reference),
    permission_scope: permissionScope,
    approval_state: 'not_required',
    execution_status: 'QUEUED',
    event_sequence: [],
    artifact_references: [],
    verification_result: null,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

/** Append one ordered event. Sequence numbers are monotonic per task. */
export function appendTaskEvent(task, type, data = {}, { now = () => new Date() } = {}) {
  if (!EVENT_TYPES.includes(type)) {
    throw new TaskContractError('UNKNOWN_EVENT_TYPE', `Unsupported event type: ${type}`);
  }
  const seq = (task.event_sequence.at(-1)?.seq || 0) + 1;
  const event = { seq, at: now().toISOString(), type, ...data };
  task.event_sequence.push(event);
  task.updated_at = event.at;
  return event;
}

export function appendArtifactReference(task, artifact, { now = () => new Date() } = {}) {
  const reference = {
    artifact_id: artifact.artifact_id || `art_${randomUUID()}`,
    name: artifact.name,
    kind: artifact.kind || 'file',
    bytes: artifact.bytes ?? null,
    sha256: artifact.sha256 || null,
    created_at: now().toISOString(),
  };
  task.artifact_references.push(reference);
  task.updated_at = reference.created_at;
  return reference;
}

export function setTaskStatus(task, status, { now = () => new Date() } = {}) {
  if (!EXECUTION_STATUSES.includes(status)) {
    throw new TaskContractError('UNKNOWN_STATUS', `Unsupported execution_status: ${status}`);
  }
  task.execution_status = status;
  task.updated_at = now().toISOString();
  return task;
}

/** Verify that every required contract field is present and well formed. */
export function validateCanonicalTask(task) {
  const missing = [];
  const required = [
    'task_id', 'workspace_id', 'agent_id', 'execution_provider', 'task_description',
    'context_reference', 'permission_scope', 'approval_state', 'execution_status',
    'event_sequence', 'artifact_references', 'verification_result',
  ];
  for (const field of required) {
    if (!(field in task)) missing.push(field);
  }
  if (missing.length) {
    throw new TaskContractError('INVALID_TASK', `Missing canonical fields: ${missing.join(', ')}`);
  }
  if (!Array.isArray(task.event_sequence)) throw new TaskContractError('INVALID_TASK', 'event_sequence must be an array');
  if (!Array.isArray(task.artifact_references)) throw new TaskContractError('INVALID_TASK', 'artifact_references must be an array');
  for (let i = 1; i < task.event_sequence.length; i += 1) {
    if (task.event_sequence[i].seq !== task.event_sequence[i - 1].seq + 1) {
      throw new TaskContractError('INVALID_EVENT_SEQUENCE', 'event_sequence is not monotonic');
    }
  }
  return true;
}
