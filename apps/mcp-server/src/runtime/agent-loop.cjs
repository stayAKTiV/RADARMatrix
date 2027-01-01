'use strict';

/**
 * RADARMatrix Agent Loop — state model (RADAR_AGENT_LOOP, Phase 1)
 *
 * Pure, deterministic state model for the autonomous agent loop. This module
 * performs no I/O and makes no decisions about execution; it defines the
 * honest state machine the durable task queue, scheduler and worker use.
 *
 * Design rules (deliberate, do not relax):
 *   1. Every task transition must be legal. Illegal transitions are refused,
 *      never silently applied — the same honesty rule as the laboratory ledger.
 *   2. Terminal states are terminal. COMPLETED, CANCELLED and DEAD_LETTER have
 *      no outgoing transitions.
 *   3. Priorities are ordered P0 (highest) to P4 (lowest). Low-priority
 *      exploration must never be allowed to starve critical work by construction
 *      of the ordering, and scheduling prefers higher priority first.
 *   4. The operating cycle stages advance forward only:
 *      OBSERVE → UNDERSTAND → PRIORITISE → PLAN → ASSIGN → EXECUTE → VERIFY →
 *      RECORD → LEARN → CONTINUE. CONTINUE is terminal for a cycle; a new cycle
 *      starts at OBSERVE on a new or resumed task.
 *   5. Errors are classified before any retry decision. Permanent failures are
 *      never retried; transient failures are retried with bounded backoff.
 */

const TASK_STATUSES = Object.freeze([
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

const TERMINAL_STATUSES = Object.freeze(['COMPLETED', 'CANCELLED', 'DEAD_LETTER']);

const TRANSITIONS = Object.freeze({
  QUEUED: ['RUNNING', 'CANCELLED', 'SUSPENDED', 'APPROVAL_WAITING'],
  RUNNING: ['COMPLETED', 'FAILED', 'SUSPENDED', 'APPROVAL_WAITING', 'CANCELLED'],
  // APPROVAL_WAITING means a result has been produced and awaits an
  // authorised approver to finalise it: APPROVE completes, REJECT cancels.
  // The producing agent can never approve its own high-impact result.
  APPROVAL_WAITING: ['COMPLETED', 'CANCELLED'],
  FAILED: ['RETRYABLE', 'DEAD_LETTER', 'CANCELLED'],
  RETRYABLE: ['QUEUED', 'CANCELLED', 'DEAD_LETTER'],
  SUSPENDED: ['QUEUED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  DEAD_LETTER: [],
});

const PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3', 'P4']);

const CYCLE_STAGES = Object.freeze([
  'OBSERVE',
  'UNDERSTAND',
  'PRIORITISE',
  'PLAN',
  'ASSIGN',
  'EXECUTE',
  'VERIFY',
  'RECORD',
  'LEARN',
  'CONTINUE',
]);

const ERROR_CLASSES = Object.freeze([
  'TRANSIENT',
  'PERMANENT',
  'AUTHENTICATION',
  'PERMISSION',
  'RATE_LIMIT',
  'PROVIDER_OUTAGE',
  'INVALID_INPUT',
  'VALIDATION_FAILURE',
  'APPROVAL_REQUIRED',
]);

class AgentLoopError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentLoopError';
    this.code = code;
    Object.assign(this, details);
  }
}

function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function canTransition(from, to) {
  if (!TASK_STATUSES.includes(from) || !TASK_STATUSES.includes(to)) return false;
  return (TRANSITIONS[from] || []).includes(to);
}

/** Return a new task with the transition applied; never mutate the input. */
function transitionTask(task, to, { now = () => new Date().toISOString(), reason = null } = {}) {
  if (!task || typeof task !== 'object') throw new AgentLoopError('INVALID_TASK', 'A task object is required');
  if (!TASK_STATUSES.includes(to)) throw new AgentLoopError('UNKNOWN_STATUS', `Unknown task status: ${to}`, { status: to });
  if (!canTransition(task.status, to)) {
    throw new AgentLoopError(
      'ILLEGAL_TRANSITION',
      `Illegal task transition: ${task.status} → ${to}`,
      { from: task.status, to },
    );
  }
  const updated = {
    ...task,
    status: to,
    updatedAt: now(),
    ...(reason ? { lastTransitionReason: reason } : {}),
  };
  if (to === 'RUNNING') updated.startedAt = updated.startedAt || updated.updatedAt;
  if (to === 'COMPLETED') updated.completedAt = updated.updatedAt;
  return updated;
}

/** Advance the operating cycle one stage forward. CONTINUE is terminal. */
function advanceCycle(task, { now = () => new Date().toISOString() } = {}) {
  const stage = task.cycleStage || 'OBSERVE';
  const index = CYCLE_STAGES.indexOf(stage);
  if (index === -1) throw new AgentLoopError('UNKNOWN_CYCLE_STAGE', `Unknown cycle stage: ${stage}`, { stage });
  if (index === CYCLE_STAGES.length - 1) {
    throw new AgentLoopError('CYCLE_COMPLETE', 'Cycle already reached CONTINUE; start a new cycle for resumed work', { stage });
  }
  return { ...task, cycleStage: CYCLE_STAGES[index + 1], cycleUpdatedAt: now() };
}

/** P0 sorts first; lower numeric value = higher priority. */
function comparePriority(a, b) {
  const pa = PRIORITIES.indexOf(a);
  const pb = PRIORITIES.indexOf(b);
  if (pa === -1 || pb === -1) throw new AgentLoopError('INVALID_PRIORITY', `Unknown priority: ${pa === -1 ? a : b}`);
  return pa - pb;
}

function isValidPriority(priority) {
  return PRIORITIES.includes(priority);
}

/**
 * Classify an error into the controlled vocabulary. Matching is deliberately
 * conservative and order-dependent: specific classes first, transient network
 * and server failures next, unknown errors are PERMANENT so they are never
 * retried blindly.
 */
function classifyError(error) {
  const code = String((error && (error.code || error.name)) || '').toUpperCase();
  const message = String((error && error.message) || error || '').toLowerCase();
  const haystack = `${code} ${message}`;

  // An explicit provider-outage code is retryable even when the message does
  // not contain a keyword. The class name is preserved (PROVIDER_OUTAGE) so
  // callers and tests that assert on it keep working.
  if (code === 'PROVIDER_OUTAGE') return 'PROVIDER_OUTAGE';
  if (code === 'TIMEOUT') return 'TRANSIENT';

  if (/(rate.?limit|429|quota)/.test(haystack)) return 'RATE_LIMIT';
  if (/(permission|forbidden|not allowed|denied|403)/.test(haystack)) return 'PERMISSION';
  if (/(unauthorized|unauthenticated|invalid.*key|401|credentials|token)/.test(haystack)) return 'AUTHENTICATION';
  if (/(approval|approver)/.test(haystack)) return 'APPROVAL_REQUIRED';
  if (/(invalid_input|bad_request|validation|schema|malformed)/.test(haystack)) return 'INVALID_INPUT';
  if (/(provider.*(down|outage|unavailable))/.test(haystack)) return 'PROVIDER_OUTAGE';
  if (/(timeout|temporar|overloaded|network|socket|enotfound|etimedout|econnrefused|econnreset|500|502|503|internal)/.test(haystack)) return 'TRANSIENT';
  return 'PERMANENT';
}

/** Permanent classes are never retried. APPROVAL_REQUIRED is never retried. */
function isRetryableClass(errorClass) {
  return ['TRANSIENT', 'RATE_LIMIT', 'PROVIDER_OUTAGE'].includes(errorClass);
}

/**
 * Exponential backoff with full jitter. Deterministic when `random` is
 * injected (tests); uses Math.random otherwise.
 *
 * nextRetryAt = now + min(baseMs * 2^attempt, maxMs) * jitter(0.5..1)
 */
function nextRetryAt({ attempt, now = Date.now(), baseMs = 1000, maxMs = 60000, random = Math.random }) {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new AgentLoopError('INVALID_ATTEMPT', 'attempt must be a positive integer', { attempt });
  }
  const exponential = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
  const jittered = exponential * (0.5 + random() * 0.5);
  return new Date(now + Math.floor(jittered)).toISOString();
}

/** Build a new task in QUEUED state at cycle stage OBSERVE. */
/**
 * Canonical task envelope (Phase 2, additive).
 *
 * Every interface (Console, Matrix API, MCP gateway, Master Intelligence,
 * workers, D1 queue) references the SAME task record. The envelope carries
 * the fields the M4 domain contract requires (workspace_id,
 * idempotency_key, assigned specialist, approval state) plus actor, model,
 * permissions and context references. Rules:
 *  - Values are sanitized, bounded, and must never contain credentials.
 *  - permissions is an allowlist of tool names (strings), never grants.
 *    Authority is derived server-side at execution time; a skill or task
 *    referencing a tool never grants it (HANDOFF delegation law).
 *  - approvalState starts NOT_REQUIRED unless requiresApproval, then
 *    PENDING. Tokens are never stored in the envelope (M4 domain law 3).
 *  - idempotencyKey scopes dedupe per workspace (M4 domain law 2).
 */
const ENVELOPE_APPROVAL_STATES = Object.freeze([
  'NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED', 'EXPIRED',
]);

function envelopeString(value, field, maxLength = 200) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new AgentLoopError('INVALID_ENVELOPE', `Envelope field ${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/secret|password|api[_-]?key|bearer/i.test(trimmed)) {
    throw new AgentLoopError('INVALID_ENVELOPE', `Envelope field ${field} must not contain credential material`);
  }
  return trimmed.slice(0, maxLength);
}

function envelopeStringList(value, field, { maxItems = 32, maxLength = 200 } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new AgentLoopError('INVALID_ENVELOPE', `Envelope field ${field} must be an array of strings`);
  }
  return value.slice(0, maxItems).map((item) => {
    const v = envelopeString(item, field, maxLength);
    if (v === null) throw new AgentLoopError('INVALID_ENVELOPE', `Envelope field ${field} entries must be non-empty strings`);
    return v;
  });
}

function normalizeEnvelope(input, { requiresApproval = false } = {}) {
  const source = (input && typeof input === 'object' && input.envelope && typeof input.envelope === 'object')
    ? input.envelope
    : {};
  const pick = (camel, snake) => (source[camel] !== undefined ? source[camel] : (input ? input[camel] ?? input[snake] : undefined));
  let approvalState = envelopeString(pick('approvalState', 'approval_state'), 'approvalState', 32)
    || (requiresApproval ? 'PENDING' : 'NOT_REQUIRED');
  if (!ENVELOPE_APPROVAL_STATES.includes(approvalState)) {
    throw new AgentLoopError('INVALID_ENVELOPE', `Unknown approval state: ${approvalState}`);
  }
  if (requiresApproval && approvalState === 'NOT_REQUIRED') approvalState = 'PENDING';
  const modelSource = (source.model && typeof source.model === 'object') ? source.model : {};
  return {
    workspaceId: envelopeString(pick('workspaceId', 'workspace_id'), 'workspaceId'),
    actor: envelopeString(pick('actor', 'actor_id') ?? pick('actorId', 'actor_id'), 'actor'),
    contextRefs: envelopeStringList(pick('contextRefs', 'context_refs'), 'contextRefs'),
    specialistId: envelopeString(pick('specialistId', 'specialist_id') ?? input?.agentId, 'specialistId'),
    model: {
      providerId: envelopeString(modelSource.providerId ?? pick('modelProviderId', 'model_provider_id'), 'model.providerId'),
      modelId: envelopeString(modelSource.modelId ?? pick('modelId', 'model_id'), 'model.modelId'),
    },
    permissions: envelopeStringList(pick('permissions', 'permissions'), 'permissions', { maxItems: 64 }),
    approvalState,
    idempotencyKey: envelopeString(pick('idempotencyKey', 'idempotency_key'), 'idempotencyKey'),
  };
}

/** Map the runtime queue status to the M4 contract TaskState vocabulary. */
function toContractTaskState(task) {
  if (!task || typeof task !== 'object') return 'BLOCKED';
  switch (task.status) {
    case 'QUEUED': return task.requiresApproval ? 'AWAITING_APPROVAL' : 'READY';
    case 'RUNNING': return 'EXECUTING';
    case 'APPROVAL_WAITING': return 'AWAITING_APPROVAL';
    case 'SUSPENDED': return 'BLOCKED';
    case 'FAILED':
    case 'DEAD_LETTER': return 'FAILED';
    case 'CANCELLED': return 'CANCELLED';
    case 'COMPLETED': {
      const verdict = task.verification && task.verification.verdict;
      if (verdict === 'VERIFIED') return 'COMPLETED_VERIFIED';
      if (verdict === 'VERIFICATION_FAILED') return 'VERIFICATION_FAILED';
      return 'COMPLETED_UNVERIFIED';
    }
    default: return 'BLOCKED';
  }
}

/** Build a new task in QUEUED state at cycle stage OBSERVE. */
function createTask(input, { now = () => new Date().toISOString(), id } = {}) {
  if (!input || typeof input !== 'object') throw new AgentLoopError('INVALID_INPUT', 'Task input must be an object');
  if (!input.kind || typeof input.kind !== 'string') throw new AgentLoopError('INVALID_INPUT', 'Task kind is required');
  const priority = input.priority || 'P2';
  if (!isValidPriority(priority)) throw new AgentLoopError('INVALID_PRIORITY', `Unknown priority: ${priority}`);
  const timestamp = now();
  const envelope = normalizeEnvelope(input, { requiresApproval: Boolean(input.requiresApproval) });
  return {
    id: id || `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    kind: input.kind,
    status: 'QUEUED',
    priority,
    cycleStage: 'OBSERVE',
    projectId: input.projectId || null,
    departmentId: input.departmentId || null,
    correlationId: input.correlationId || null,
    agentId: input.agentId || null,
    input: input.input || {},
    collaboration: input.collaboration || null,
    requiresApproval: Boolean(input.requiresApproval),
    envelope,
    contractState: toContractTaskState({ status: 'QUEUED', requiresApproval: Boolean(input.requiresApproval) }),
    maxAttempts: Number.isInteger(input.maxAttempts) && input.maxAttempts > 0 ? input.maxAttempts : 3,
    attempts: 0,
    nextRetryAt: null,
    lease: null,
    checkpoint: null,
    result: null,
    verification: null,
    executionLog: [{ at: timestamp, event: 'created', status: 'QUEUED' }],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

module.exports = {
  AgentLoopError,
  TASK_STATUSES,
  TERMINAL_STATUSES,
  TRANSITIONS,
  PRIORITIES,
  CYCLE_STAGES,
  ERROR_CLASSES,
  ENVELOPE_APPROVAL_STATES,
  normalizeEnvelope,
  toContractTaskState,
  isTerminal,
  canTransition,
  transitionTask,
  advanceCycle,
  comparePriority,
  isValidPriority,
  classifyError,
  isRetryableClass,
  nextRetryAt,
  createTask,
};
