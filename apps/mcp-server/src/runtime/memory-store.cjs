'use strict';

/**
 * RADARMatrix Governed Memory Store (Phase 2 — memory and knowledge architecture)
 *
 * Enforces the per-agent memory_policy declared in the canonical agent registry
 * (apps/agent-skills/agent-registry.json -> memoryPolicies) over a governed
 * memory model with eight distinct scopes:
 *
 *   founder       founder / institutional memory (CZA OF REM)
 *   organization  organizational memory (All Father, master intelligence)
 *   project       project memory (project-scoped agents)
 *   agent         agent-specific memory
 *   session       session context (ephemeral, owner-only)
 *   research      research knowledge (research agents)
 *   execution     execution history (written by the runtime only)
 *   audit         audit records (append-only, audit-policy readers only)
 *
 * Honesty and governance rules:
 *   - Access is derived ONLY from the agent's memory_policy in the registry.
 *     An agent never inherits its parent's memory access.
 *   - Project-scope records are additionally filtered by projectId: a project
 *     agent reads only the project context it was given, never another project.
 *   - Session records are readable/writable only by the owning agent.
 *   - Execution history is written by the runtime actor only; an agent reads
 *     only its own execution records (or all of them with audit read access).
 *   - Audit records are append-only and readable only by policies that list
 *     'audit' in their read scopes.
 *   - Provenance is mandatory. A record defaults to UNVERIFIED. A record may
 *     only be marked VERIFIED with an explicit verifiedBy attribution; a
 *     MODEL_GENERATED record is never returned by getVerifiedFacts().
 *   - Every read and write is recorded in the audit log with a trace id, so
 *     retrieval is traceable.
 *
 * Persistence: the store accepts an optional `persistence` backend
 * ({ load(), save(snapshot) }). Without one it is IN-MEMORY only. The durable
 * file-backed backend lives in memory-store-durable.cjs and uses the same
 * interface and the same policy enforcement.
 */

const { resolve } = require('node:path');
const eco = require('./agent-ecosystem.cjs');

const MEMORY_SCOPES = [
  'founder', 'organization', 'project', 'agent', 'session',
  'research', 'execution', 'audit',
];

const PROVENANCE = ['VERIFIED', 'MODEL_GENERATED', 'UNVERIFIED'];

const RUNTIME_ACTOR = 'runtime';

class MemoryStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'MemoryStoreError';
    this.code = code;
    this.status = status;
  }
}

function loadRegistry() {
  return eco.loadAgentRegistry();
}

function policyFor(agent, registry) {
  const policies = registry.memoryPolicies || {};
  const name = agent.memory_policy;
  const policy = policies[name];
  if (!policy) throw new MemoryStoreError('UNKNOWN_MEMORY_POLICY', `Agent ${agent.id} references unknown memory policy: ${name}`, 500);
  return policy;
}

function getAgentOrThrow(agentId, registry) {
  const agent = (registry.agents || []).find((a) => a.id === agentId);
  if (!agent) throw new MemoryStoreError('UNKNOWN_AGENT', `Unknown agent: ${agentId}`, 404);
  return agent;
}

/**
 * Create an in-memory governed memory store.
 * @param {object} options
 * @param {object} [options.registry] canonical agent registry (default: loaded from disk)
 * @param {object} [options.auditLog] audit log from agent-ecosystem.createAuditLog()
 * @param {() => string} [options.now] clock (ISO string)
 */
function createMemoryStore({ registry = loadRegistry(), auditLog = eco.createAuditLog(), now = () => new Date().toISOString(), persistence = null } = {}) {
  const records = new Map();
  let sequence = 0;

  if (persistence) {
    const snapshot = persistence.load();
    for (const record of (snapshot && snapshot.records) || []) records.set(record.id, record);
    sequence = (snapshot && Number.isInteger(snapshot.sequence)) ? snapshot.sequence : records.size;
  }

  function persist() {
    if (!persistence) return;
    persistence.save({ records: [...records.values()], sequence });
  }

  function nextId() {
    sequence += 1;
    return `mem_${String(sequence).padStart(6, '0')}`;
  }

  function audit(event) {
    return auditLog.record(event);
  }

  function resolveActor(agentId) {
    if (agentId === RUNTIME_ACTOR) return { actor: RUNTIME_ACTOR, agent: null, policy: null };
    const agent = getAgentOrThrow(agentId, registry);
    return { actor: agentId, agent, policy: policyFor(agent, registry) };
  }

  /**
   * Write a memory record on behalf of an agent (or the runtime actor).
   * Enforces the agent's write scopes and scope-specific ownership rules.
   */
  function write(agentId, entry) {
    if (!entry || typeof entry !== 'object') throw new MemoryStoreError('INVALID_ENTRY', 'Memory entry must be an object');
    const { scope, content, projectId = null, sessionId = null, provenance = 'UNVERIFIED', source = null, tags = [], verifiedBy = null, expiresAt = null } = entry;

    if (!MEMORY_SCOPES.includes(scope)) throw new MemoryStoreError('UNKNOWN_SCOPE', `Unknown memory scope: ${scope}`);
    if (typeof content !== 'string' || content.trim().length === 0) throw new MemoryStoreError('EMPTY_CONTENT', 'Memory content must be a non-empty string');
    if (!PROVENANCE.includes(provenance)) throw new MemoryStoreError('UNKNOWN_PROVENANCE', `Unknown provenance: ${provenance}`);
    if (provenance === 'VERIFIED' && (typeof verifiedBy !== 'string' || verifiedBy.trim().length === 0)) {
      throw new MemoryStoreError('VERIFICATION_ATTRIBUTION_REQUIRED', 'A VERIFIED record requires an explicit verifiedBy attribution', 403);
    }

    const { actor, agent, policy } = resolveActor(agentId);

    if (actor === RUNTIME_ACTOR) {
      // The runtime may write execution history and audit records only.
      if (!['execution', 'audit'].includes(scope)) {
        throw new MemoryStoreError('PERMISSION_DENIED', `The runtime actor may only write execution and audit records (got ${scope})`, 403);
      }
    } else {
      // Session context is ephemeral, owner-only scratch: any agent may write
      // its own session records (read is restricted to the owner + session).
      if (scope !== 'session' && !(policy.write || []).includes(scope)) {
        throw new MemoryStoreError('PERMISSION_DENIED', `${agent.id} (policy ${agent.memory_policy}) is not permitted to write ${scope} memory`, 403);
      }
      if (scope === 'execution' || scope === 'audit') {
        throw new MemoryStoreError('PERMISSION_DENIED', `${scope} records are written by the runtime only`, 403);
      }
    }

    if (scope === 'project' && (typeof projectId !== 'string' || projectId.trim().length === 0)) {
      throw new MemoryStoreError('PROJECT_REQUIRED', 'Project-scope memory requires a projectId');
    }
    if (scope === 'session' && (typeof sessionId !== 'string' || sessionId.trim().length === 0)) {
      throw new MemoryStoreError('SESSION_REQUIRED', 'Session-scope memory requires a sessionId');
    }

    const record = {
      id: nextId(),
      scope,
      projectId: scope === 'project' ? projectId : projectId || null,
      sessionId: scope === 'session' ? sessionId : null,
      ownerAgentId: actor === RUNTIME_ACTOR ? null : actor,
      content,
      provenance,
      verifiedBy: provenance === 'VERIFIED' ? verifiedBy : null,
      source,
      tags: Array.isArray(tags) ? tags.slice() : [],
      retention: actor === RUNTIME_ACTOR ? (scope === 'audit' ? 'audit' : 'execution') : policy.retention,
      createdAt: now(),
      expiresAt,
    };
    records.set(record.id, record);
    persist();
    audit({ type: 'memory.write', actor, scope, recordId: record.id, projectId: record.projectId, provenance });
    return { ...record };
  }

  /** Whether `agent` may read `record` under its policy and context. */
  function canRead(agent, policy, record, context = {}) {
    if (record.scope === 'session') {
      return record.ownerAgentId === agent.id && record.sessionId === context.sessionId;
    }
    if (record.scope === 'execution') {
      if ((policy.read || []).includes('audit')) return true;
      return record.ownerAgentId === agent.id;
    }
    if (!(policy.read || []).includes(record.scope)) return false;
    if (record.scope === 'project') {
      return typeof context.projectId === 'string' && record.projectId === context.projectId;
    }
    return true;
  }

  /**
   * Read records visible to an agent. Returns records plus a trace describing
   * the policy and context used, so retrieval is traceable.
   */
  function read(agentId, { scope = null, projectId = null, sessionId = null, includeModelGenerated = true } = {}) {
    const { actor, agent, policy } = resolveActor(agentId);
    if (actor === RUNTIME_ACTOR) throw new MemoryStoreError('PERMISSION_DENIED', 'The runtime actor does not read agent memory through this API', 403);
    if (scope !== null && !MEMORY_SCOPES.includes(scope)) throw new MemoryStoreError('UNKNOWN_SCOPE', `Unknown memory scope: ${scope}`);

    const context = { projectId, sessionId };
    const visible = [];
    for (const record of records.values()) {
      if (scope !== null && record.scope !== scope) continue;
      if (!includeModelGenerated && record.provenance === 'MODEL_GENERATED') continue;
      if (canRead(agent, policy, record, context)) visible.push({ ...record });
    }
    const trace = {
      traceId: `trace_${Date.now()}_${sequence}`,
      agentId: agent.id,
      policy: agent.memory_policy,
      readScopes: (policy.read || []).slice(),
      context: { projectId, sessionId },
      returned: visible.length,
      at: now(),
    };
    audit({ type: 'memory.read', actor: agent.id, scope, returned: visible.length, traceId: trace.traceId });
    return { records: visible, trace };
  }

  /** Verified facts only: excludes MODEL_GENERATED and UNVERIFIED records. */
  function getVerifiedFacts(agentId, options = {}) {
    const { records: visible, trace } = read(agentId, { ...options, includeModelGenerated: false });
    return { records: visible.filter((r) => r.provenance === 'VERIFIED'), trace };
  }

  /** Simple substring search over the records the agent may read. */
  function search(agentId, query, options = {}) {
    if (typeof query !== 'string' || query.trim().length === 0) throw new MemoryStoreError('EMPTY_QUERY', 'A search query is required');
    const { records: visible, trace } = read(agentId, options);
    const needle = query.toLowerCase();
    const matches = visible.filter((r) => r.content.toLowerCase().includes(needle) || r.tags.some((t) => String(t).toLowerCase().includes(needle)));
    return { records: matches, trace };
  }

  /**
   * Remove expired records. Audit records are append-only and are NEVER
   * removed by a purge. Returns the number removed.
   */
  function purgeExpired(at = now()) {
    let removed = 0;
    for (const [id, record] of records.entries()) {
      if (record.scope === 'audit') continue;
      if (record.expiresAt && record.expiresAt <= at) { records.delete(id); removed += 1; }
    }
    if (removed > 0) { persist(); audit({ type: 'memory.purge', removed, at }); }
    return removed;
  }

  function size() { return records.size; }

  return { write, read, getVerifiedFacts, search, purgeExpired, size, auditLog, durable: Boolean(persistence) };
}

module.exports = {
  MemoryStoreError,
  MEMORY_SCOPES,
  PROVENANCE,
  RUNTIME_ACTOR,
  createMemoryStore,
  policyFor,
};
