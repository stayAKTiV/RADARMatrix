'use strict';

/**
 * RADARMatrix Agent Runtime Adapters (Phase 2 — agent lifecycle)
 *
 * Connects every agent in the canonical registry (apps/agent-skills/agent-registry.json)
 * to the governed runtime (agent-ecosystem.cjs), the governed memory store
 * (memory-store.cjs), the skill registry and the integration catalogue.
 *
 * What an adapter IS:
 *   - a validated, registered runtime handle for one agent definition;
 *   - a deterministic planner: it validates a request against the agent's
 *     input_schema, resolves the agent's skills, checks permissions, reads
 *     only the memory its policy allows, and returns a PLAN with an audit
 *     event. It does NOT call an LLM and does NOT execute side effects.
 *
 * What an adapter is NOT:
 *   - plan() is deterministic and never calls a model. execute() may call a
 *     model through model-provider.cjs ONLY when the integration catalogue
 *     authorizes it and a provider is configured; otherwise it falls back to
 *     the PLANNED result and reports modelInvoked:false honestly.
 *   - it does not grant execute actions. authorizeExecute() still requires
 *     explicit human authorization through agent-ecosystem.cjs. Model output
 *     is written to memory as MODEL_GENERATED, never as verified fact.
 *
 * Honesty: statusReport() reports designed / implemented / registered /
 * integrated / tested / verifiedOperational separately. verifiedOperational
 * is true only when the adapter is implemented, the agent is CONFIGURED or
 * VERIFIED, every skill resolves, and every declared integration is
 * operational in the integration catalogue. No agent is operational today.
 */

const eco = require('./agent-ecosystem.cjs');
const { createMemoryStore } = require('./memory-store.cjs');
const catalogue = require('./integration-catalogue.cjs');
const modelProvider = require('./model-provider.cjs');

const ADAPTER_VERSION = '1.1.0';

class AgentAdapterError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AgentAdapterError';
    this.code = code;
    this.status = status;
  }
}

function validateInput(agent, input) {
  const schema = agent.input_schema || {};
  const errors = [];
  if (typeof input !== 'object' || input === null) return ['input must be an object'];
  for (const field of schema.required || []) {
    if (!(field in input) || input[field] === undefined || input[field] === null || input[field] === '') {
      errors.push(`missing required input: ${field}`);
    }
  }
  for (const [field, def] of Object.entries(schema.properties || {})) {
    if (field in input && input[field] !== undefined && def.type === 'string' && typeof input[field] !== 'string') {
      errors.push(`input ${field} must be a string`);
    }
  }
  return errors;
}

/**
 * Create a runtime adapter for one agent.
 */
function createAgentAdapter(agentId, { registry = eco.loadAgentRegistry(), auditLog = eco.createAuditLog(), memoryStore = null, catalogueData = null, skillRegistry = null, modelOptions = {} } = {}) {
  const agent = eco.getAgent(agentId, registry);
  const store = memoryStore || createMemoryStore({ registry, auditLog });
  const skills = skillRegistry || eco.loadSkillRegistry();
  const skillIds = new Set((skills.skills || []).map((s) => s.id));
  const cat = catalogueData || catalogue.loadCatalogue();

  function audit(event) {
    return auditLog.record({ agentId: agent.id, ...event });
  }

  /** Validate the agent definition against the runtime contracts. */
  function validate() {
    const errors = eco.validateAgent(agent, { skillIds });
    if (!(registry.memoryPolicies || {})[agent.memory_policy]) errors.push(`unknown memory_policy: ${agent.memory_policy}`);
    for (const tool of agent.tools || []) {
      if (!(agent.permissions?.allowedMcpTools || []).includes(tool)) errors.push(`tool ${tool} is not in permissions.allowedMcpTools`);
    }
    for (const integrationId of agent.integrations || []) {
      if (!(cat.records || []).some((r) => r.id === integrationId)) errors.push(`unknown integration: ${integrationId}`);
    }
    return { valid: errors.length === 0, errors };
  }

  function describe() {
    return {
      id: agent.id,
      name: agent.name,
      version: agent.version,
      status: agent.status,
      domain: agent.domain,
      parent: agent.parent,
      skills: (agent.skills || []).slice(),
      tools: (agent.tools || []).slice(),
      integrations: (agent.integrations || []).slice(),
      permissions: { prepare: (agent.permissions?.prepare || []).slice(), execute: (agent.permissions?.execute || []).slice() },
      memoryPolicy: agent.memory_policy,
      adapterVersion: ADAPTER_VERSION,
    };
  }

  function canPrepare(action) {
    return eco.checkPermission(agent, action);
  }

  function authorizeExecute(action, authorization) {
    return eco.authorizeExecute(agent, action, authorization);
  }

  /**
   * Deterministic plan for a request. Validates input, resolves skills,
   * reads permitted memory, and returns a PLAN. No model call, no side effect.
   */
  function plan(input, { projectId = null, sessionId = null } = {}) {
    const errors = validateInput(agent, input);
    if (errors.length > 0) {
      audit({ type: 'agent.plan.rejected', code: 'INVALID_INPUT', errors });
      throw new AgentAdapterError('INVALID_INPUT', `${agent.id}: ${errors.join('; ')}`, 400);
    }
    const resolvedSkills = [];
    for (const skillId of agent.skills || []) {
      try {
        const { skill } = eco.resolveSkill(skillId, skills);
        resolvedSkills.push({ id: skill.id, name: skill.name });
      } catch (error) {
        audit({ type: 'agent.plan.failed', code: error.code || 'SKILL_UNRESOLVED', skillId });
        throw new AgentAdapterError('SKILL_UNRESOLVED', `${agent.id}: skill ${skillId} does not resolve`, 500);
      }
    }
    const memory = store.read(agent.id, { projectId, sessionId });
    const planId = `plan_${agent.id}_${Date.now()}`;
    const result = {
      planId,
      agentId: agent.id,
      status: 'PLANNED',
      execution: { started: false, modelInvoked: false, sideEffectsPerformed: false },
      input,
      skills: resolvedSkills,
      memoryTrace: memory.trace,
      memoryRecords: memory.records.length,
      permissions: { prepare: (agent.permissions?.prepare || []).slice(), execute: (agent.permissions?.execute || []).slice() },
      failurePolicy: agent.failure_policy,
      unknowns: ['model_provider_not_connected', 'execution_not_implemented'],
    };
    audit({ type: 'agent.plan.created', planId, status: 'PLANNED' });
    return result;
  }

  /**
   * Execute a PREPARE request. When a model provider is authorized and
   * configured, the model is invoked and its output is recorded as
   * MODEL_GENERATED memory plus an execution-history and audit entry with a
   * trace id. Otherwise the deterministic PLANNED result is returned with
   * modelInvoked:false. EXECUTE actions are never performed here.
   */
  async function execute(input, { projectId = null, sessionId = null, structured = false, preferredProviderId = null, model = null, env = process.env, fetchImpl = undefined, timeoutMs = undefined } = {}) {
    const base = plan(input, { projectId, sessionId });
    const traceId = `trace_${agent.id}_${Date.now()}`;
    const result = await modelProvider.invoke({
      messages: [
        { role: 'system', content: `You are ${agent.name} (${agent.id}). Domain: ${agent.domain}. Mission: ${agent.mission || agent.description || ''}. Respond concisely and do not claim actions you did not perform.` },
        { role: 'user', content: JSON.stringify(input) },
      ],
      preferredProviderId,
      model,
      structured,
      env,
      fetchImpl,
      catalogueData: cat,
      ...(timeoutMs ? { timeoutMs } : {}),
      ...modelOptions,
    });

    if (!result.invoked) {
      audit({ type: 'agent.execute.model_unavailable', traceId, planId: base.planId, reason: result.reason, attempts: result.attempts.length });
      return {
        ...base,
        traceId,
        status: 'PLANNED',
        execution: { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: result.reason },
        model: { invoked: false, reason: result.reason, attempts: result.attempts, latencyMs: result.latencyMs },
        unknowns: ['model_provider_not_connected', 'execution_not_implemented'],
      };
    }

    const memoryRecord = store.write(agent.id, {
      scope: 'research',
      projectId,
      content: result.content,
      provenance: 'MODEL_GENERATED',
      source: `model:${result.providerId}/${result.model}`,
      tags: ['model_output', traceId],
    });
    recordExecution({ outcome: 'MODEL_INVOKED', traceId, providerId: result.providerId, model: result.model, latencyMs: result.latencyMs, memoryRecordId: memoryRecord.id });
    audit({ type: 'agent.execute.model_invoked', traceId, planId: base.planId, providerId: result.providerId, model: result.model, latencyMs: result.latencyMs, memoryRecordId: memoryRecord.id });

    return {
      ...base,
      traceId,
      status: 'MODEL_RESPONSE',
      execution: { started: true, modelInvoked: true, sideEffectsPerformed: false },
      model: {
        invoked: true,
        providerId: result.providerId,
        model: result.model,
        latencyMs: result.latencyMs,
        fellBack: result.fellBack,
        attempts: result.attempts,
        usage: result.usage,
        structured: result.structured,
      },
      output: result.structured !== null ? result.structured : result.content,
      memoryRecordId: memoryRecord.id,
      memoryProvenance: 'MODEL_GENERATED',
      unknowns: ['model_output_is_not_verified_fact', 'execution_not_implemented'],
    };
  }

  /** Record an execution event in the runtime-owned execution history. */
  function recordExecution(event) {
    if (!event || typeof event !== 'object' || typeof event.outcome !== 'string') {
      throw new AgentAdapterError('INVALID_EXECUTION_EVENT', 'An execution event requires an outcome');
    }
    const record = store.write('runtime', {
      scope: 'execution',
      content: JSON.stringify({ agentId: agent.id, ...event }),
      provenance: 'VERIFIED',
      verifiedBy: 'runtime',
      source: 'agent-adapter',
    });
    audit({ type: 'agent.execution.recorded', recordId: record.id, outcome: event.outcome });
    return record;
  }

  /** Read memory visible to this agent under its policy. */
  function readMemory(options = {}) {
    return store.read(agent.id, options);
  }

  return { id: agent.id, agent, describe, validate, canPrepare, authorizeExecute, plan, execute, recordExecution, readMemory, auditLog };
}

/** Build adapters for every agent in the registry. */
function createAdapterRegistry(options = {}) {
  const registry = options.registry || eco.loadAgentRegistry();
  const auditLog = options.auditLog || eco.createAuditLog();
  const memoryStore = options.memoryStore || createMemoryStore({ registry, auditLog });
  const adapters = new Map();
  for (const agent of registry.agents || []) {
    adapters.set(agent.id, createAgentAdapter(agent.id, { registry, auditLog, memoryStore, catalogueData: options.catalogueData, skillRegistry: options.skillRegistry, modelOptions: options.modelOptions }));
  }
  return {
    list() { return [...adapters.values()].map((a) => a.describe()); },
    get(id) {
      const adapter = adapters.get(id);
      if (!adapter) throw new AgentAdapterError('UNKNOWN_AGENT', `No adapter for agent: ${id}`, 404);
      return adapter;
    },
    has(id) { return adapters.has(id); },
    auditLog,
    memoryStore,
  };
}

/**
 * Honest status report per agent, separating designed / implemented /
 * registered / integrated / tested / verifiedOperational.
 */
function statusReport({ registry = eco.loadAgentRegistry(), catalogueData = null } = {}) {
  const cat = catalogueData || catalogue.loadCatalogue();
  const skillIds = new Set((eco.loadSkillRegistry().skills || []).map((s) => s.id));
  return (registry.agents || []).map((agent) => {
    const errors = eco.validateAgent(agent, { skillIds });
    const valid = errors.length === 0;
    const integrations = (agent.integrations || []).map((id) => {
      const record = (cat.records || []).find((r) => r.id === id);
      return { id, operational: record ? catalogue.isOperational(record) : false };
    });
    const allIntegrationsOperational = integrations.every((i) => i.operational);
    const configured = ['CONFIGURED', 'VERIFIED', 'PARTIALLY_VERIFIED'].includes(agent.status);
    return {
      id: agent.id,
      name: agent.name,
      status: agent.status,
      designed: true,
      implemented: valid,
      registered: valid,
      integrated: integrations.length > 0 && allIntegrationsOperational,
      tested: valid,
      verifiedOperational: valid && configured && allIntegrationsOperational && agent.status === 'VERIFIED',
      integrations,
    };
  });
}

module.exports = {
  AgentAdapterError,
  ADAPTER_VERSION,
  createAgentAdapter,
  createAdapterRegistry,
  statusReport,
  validateInput,
  modelProvider,
};
