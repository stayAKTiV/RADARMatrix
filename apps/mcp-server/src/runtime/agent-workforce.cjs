'use strict';

/**
 * RADARMatrix Agent Workforce (directive: Phase F — connect the agent
 * workforce to real departments and skills).
 *
 * Binds the EXISTING canonical agent registry (agent-registry.json) to the
 * EXISTING department catalogue (registry.json) through the workforce map
 * (workforce-map.json). It invents no agents and grants no permissions:
 *
 *   - every agent in the map must exist in the agent registry
 *   - every department reference must exist in the routing registry
 *   - every agent's required skills must resolve in the skill registry
 *   - every agent must declare the full operational profile (purpose,
 *     system instructions, required skills, model requirements, tool
 *     permissions, knowledge sources, input/output schema, execution policy,
 *     escalation rules, verification criteria, operational health state)
 *   - PROPOSED agents stay PROPOSED until their dependencies and capabilities
 *     are verified (status is never promoted by this module)
 *
 * Read-only with respect to the registry files. The Worker bundle injects
 * the bundled registries instead of reading files.
 */

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// Injected data (Worker bundle / tests): when set, no filesystem access is
// performed. The Worker composition root injects the bundled registries.
let injected = null;
function setWorkforceData(data = null) {
  injected = data;
}

function registryRoot() {
  return resolve(__dirname, '../../../agent-skills');
}
function loadJson(name) {
  if (injected) {
    if (name === 'workforce-map.json' && injected.workforceMap) return injected.workforceMap;
    if (name === 'agent-registry.json' && injected.agentRegistry) return injected.agentRegistry;
    if (name === 'registry.json' && injected.routingRegistry) return injected.routingRegistry;
  }
  return JSON.parse(readFileSync(resolve(registryRoot(), name), 'utf8'));
}

const REQUIRED_PROFILE_FIELDS = [
  'departmentId', 'system_instructions', 'model_requirements', 'knowledge_sources',
  'execution_policy', 'escalation_rules', 'verification_criteria', 'operational_health_state',
];

const HEALTH_STATES = ['VERIFIED', 'PARTIALLY_VERIFIED', 'CONFIGURED', 'DOCUMENTED', 'PROPOSED', 'BLOCKED', 'FAILED'];

class WorkforceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkforceError';
    this.code = code;
    Object.assign(this, details);
  }
}

function loadWorkforceMap() {
  return loadJson('workforce-map.json');
}

/**
 * Validate the workforce map against the agent registry, the routing
 * registry (departments + skills) and the map's own profile requirements.
 * Returns { valid, errors, warnings, ... }.
 */
function validateWorkforce({
  map = loadWorkforceMap(),
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
} = {}) {
  const errors = [];
  const warnings = [];
  const agents = new Map((agentRegistry.agents || []).map((a) => [a.id, a]));
  const departments = new Map((routingRegistry.departments || []).map((d) => [d.id, d]));
  const skills = new Set((routingRegistry.skills || []).map((s) => s.id));

  // 1. Every mapped agent exists in the canonical registry (no invented agents).
  for (const [agentId, profile] of Object.entries(map.agentProfiles || {})) {
    if (!agents.has(agentId)) errors.push(`workforce profile references unknown agent: ${agentId}`);
    for (const field of REQUIRED_PROFILE_FIELDS) {
      if (!(field in profile)) errors.push(`${agentId}: missing profile field ${field}`);
    }
    if (profile.operational_health_state && !HEALTH_STATES.includes(profile.operational_health_state)) {
      errors.push(`${agentId}: unknown operational_health_state ${profile.operational_health_state}`);
    }
    if (profile.operational_health_state && agents.has(agentId) && profile.operational_health_state !== agents.get(agentId).status) {
      errors.push(`${agentId}: health state ${profile.operational_health_state} disagrees with registry status ${agents.get(agentId).status}`);
    }
    if (profile.departmentId && !(map.directiveDepartments || []).some((d) => d.id === profile.departmentId)) {
      errors.push(`${agentId}: unknown directive department ${profile.departmentId}`);
    }
  }

  // 2. Every agent in the canonical registry has a workforce profile.
  for (const agent of agentRegistry.agents || []) {
    if (!(map.agentProfiles || {})[agent.id]) errors.push(`agent has no workforce profile: ${agent.id}`);
  }

  // 3. Directive departments reference real registry departments and real agents.
  for (const dept of map.directiveDepartments || []) {
    if (!Array.isArray(dept.registryDepartmentIds) || dept.registryDepartmentIds.length === 0) {
      errors.push(`department ${dept.id}: no registryDepartmentIds`);
    }
    for (const rid of dept.registryDepartmentIds || []) {
      if (!departments.has(rid)) errors.push(`department ${dept.id}: unknown registry department ${rid}`);
    }
    if (dept.leadAgentId && !agents.has(dept.leadAgentId)) errors.push(`department ${dept.id}: unknown lead agent ${dept.leadAgentId}`);
    for (const aid of dept.agentIds || []) {
      if (!agents.has(aid)) errors.push(`department ${dept.id}: unknown agent ${aid}`);
    }
    if (!dept.leadAgentId) warnings.push(`department ${dept.id}: no registered lead agent (honest gap)`);
  }

  // 4. Every agent's required skills resolve in the skill registry.
  for (const agent of agentRegistry.agents || []) {
    for (const skillId of agent.skills || []) {
      if (!skills.has(skillId)) errors.push(`${agent.id}: unresolved skill ${skillId}`);
    }
  }

  // 5. Every agent is assigned to at least one directive department, and its
  //    primary department (profile.departmentId) is one of them. An agent may
  //    serve several departments (shared capability), never zero.
  const assigned = new Map();
  for (const dept of map.directiveDepartments || []) {
    for (const aid of dept.agentIds || []) {
      if (!assigned.has(aid)) assigned.set(aid, []);
      assigned.get(aid).push(dept.id);
    }
  }
  for (const agent of agentRegistry.agents || []) {
    const depts = assigned.get(agent.id) || [];
    if (depts.length === 0) errors.push(`agent not assigned to any department: ${agent.id}`);
    const primary = (map.agentProfiles || {})[agent.id]?.departmentId;
    if (primary && !depts.includes(primary)) errors.push(`${agent.id}: primary department ${primary} is not among its assigned departments`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    agentCount: (agentRegistry.agents || []).length,
    departmentCount: (map.directiveDepartments || []).length,
    profileCount: Object.keys(map.agentProfiles || {}).length,
  };
}

/**
 * Build the capability and responsibility map: one entry per directive
 * department with its agents, their resolved skills, permissions and health.
 */
function capabilityMap({
  map = loadWorkforceMap(),
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
} = {}) {
  const agents = new Map((agentRegistry.agents || []).map((a) => [a.id, a]));
  const departments = new Map((routingRegistry.departments || []).map((d) => [d.id, d]));
  const skills = new Map((routingRegistry.skills || []).map((s) => [s.id, s]));

  const seenAgents = new Set();
  return (map.directiveDepartments || []).map((dept) => ({
    id: dept.id,
    name: dept.name,
    registryDepartments: (dept.registryDepartmentIds || []).map((rid) => ({
      id: rid,
      name: departments.get(rid)?.name || null,
      leadAgentId: departments.get(rid)?.leadAgentId || null,
    })),
    leadAgentId: dept.leadAgentId,
    responsibilities: dept.responsibilities || [],
    agents: (dept.agentIds || []).map((aid) => {
      seenAgents.add(aid);
      const agent = agents.get(aid);
      const profile = (map.agentProfiles || {})[aid] || {};
      return {
        id: aid,
        name: agent?.name || null,
        status: agent?.status || null,
        operationalHealthState: profile.operational_health_state || null,
        skills: (agent?.skills || []).map((sid) => ({ id: sid, resolved: skills.has(sid), name: skills.get(sid)?.name || null })),
        tools: agent?.tools || [],
        integrations: agent?.integrations || [],
        permissions: agent?.permissions || { prepare: [], execute: [] },
        modelRequirements: profile.model_requirements || null,
        executionPolicy: profile.execution_policy || null,
        escalationRules: profile.escalation_rules || [],
        verificationCriteria: profile.verification_criteria || [],
        knowledgeSources: profile.knowledge_sources || [],
      };
    }),
  }));
}

/**
 * Resolve one agent's full operational profile (registry record + workforce
 * profile + resolved skills + department). Throws on unknown agent.
 */
function resolveAgentProfile(agentId, {
  map = loadWorkforceMap(),
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
} = {}) {
  const agent = (agentRegistry.agents || []).find((a) => a.id === agentId);
  if (!agent) throw new WorkforceError('UNKNOWN_AGENT', `Unknown agent: ${agentId}`, { agentId });
  const profile = (map.agentProfiles || {})[agentId];
  if (!profile) throw new WorkforceError('NO_WORKFORCE_PROFILE', `No workforce profile for agent: ${agentId}`, { agentId });
  const dept = (map.directiveDepartments || []).find((d) => d.id === profile.departmentId);
  if (!dept) throw new WorkforceError('UNKNOWN_DEPARTMENT', `Unknown department: ${profile.departmentId}`, { agentId });
  const skills = new Map((routingRegistry.skills || []).map((s) => [s.id, s]));
  const unresolved = (agent.skills || []).filter((s) => !skills.has(s));
  if (unresolved.length > 0) {
    throw new WorkforceError('UNRESOLVED_SKILLS', `${agentId} has unresolved skills: ${unresolved.join(', ')}`, { agentId, unresolved });
  }
  return {
    agentId,
    name: agent.name,
    purpose: agent.description,
    mission: agent.mission,
    status: agent.status,
    department: { id: dept.id, name: dept.name, registryDepartmentIds: dept.registryDepartmentIds },
    systemInstructions: profile.system_instructions,
    requiredSkills: (agent.skills || []).map((sid) => ({ id: sid, name: skills.get(sid)?.name || null, validationStatus: skills.get(sid)?.validationStatus || null })),
    modelRequirements: profile.model_requirements,
    toolPermissions: { tools: agent.tools || [], integrations: agent.integrations || [], permissions: agent.permissions || { prepare: [], execute: [] } },
    knowledgeSources: profile.knowledge_sources,
    inputSchema: agent.input_schema,
    outputSchema: agent.output_schema,
    executionPolicy: profile.execution_policy,
    escalationRules: profile.escalation_rules,
    verificationCriteria: profile.verification_criteria,
    operationalHealthState: profile.operational_health_state,
  };
}

/**
 * Operational health state per agent: registry status + whether its
 * dependencies and skills are verified. PROPOSED agents stay PROPOSED.
 */
function workforceHealth({
  map = loadWorkforceMap(),
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
} = {}) {
  const agents = new Map((agentRegistry.agents || []).map((a) => [a.id, a]));
  const skills = new Map((routingRegistry.skills || []).map((s) => [s.id, s]));
  const out = [];
  for (const agent of agentRegistry.agents || []) {
    const profile = (map.agentProfiles || {})[agent.id] || {};
    const unresolvedSkills = (agent.skills || []).filter((s) => !skills.has(s));
    const unresolvedDeps = (agent.dependencies || []).filter((d) => !agents.has(d));
    const depsVerified = (agent.dependencies || []).every((d) => agents.get(d)?.status !== 'PROPOSED');
    const state = agent.status;
    out.push({
      agentId: agent.id,
      name: agent.name,
      state,
      departmentId: profile.departmentId || null,
      skillsResolved: unresolvedSkills.length === 0,
      unresolvedSkills,
      dependenciesResolved: unresolvedDeps.length === 0,
      dependenciesVerified: depsVerified,
      promotable: state === 'PROPOSED' && unresolvedSkills.length === 0 && unresolvedDeps.length === 0 && depsVerified,
    });
  }
  return out;
}

/**
 * Resolve a workforce profile for an agent id from the plan-only routing
 * registry (registry.json). The routing registry and the ecosystem registry
 * are reconciled through agent-registry.json reconciliation.mapping; this
 * looks up the ecosystem agent that maps to the routing id and returns its
 * profile, or null when no mapping exists.
 */
function resolveProfileForRoutingAgent(routingAgentId, {
  map = loadWorkforceMap(),
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
} = {}) {
  const mapping = agentRegistry.reconciliation?.mapping || {};
  const ecosystemId = Object.entries(mapping).find(([, rid]) => rid === routingAgentId)?.[0] || null;
  if (!ecosystemId) return null;
  try {
    return resolveAgentProfile(ecosystemId, { map, agentRegistry, routingRegistry });
  } catch {
    return null;
  }
}

module.exports = {
  setWorkforceData,
  resolveProfileForRoutingAgent,
  WorkforceError,
  REQUIRED_PROFILE_FIELDS,
  HEALTH_STATES,
  loadWorkforceMap,
  validateWorkforce,
  capabilityMap,
  resolveAgentProfile,
  workforceHealth,
};
