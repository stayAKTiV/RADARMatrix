'use strict';

/**
 * RADARMatrix Agent Ecosystem Runtime (Phase 2 foundation)
 *
 * Governs the canonical agent registry (apps/agent-skills/agent-registry.json):
 *   - schema validation and unique-identifier enforcement
 *   - lifecycle state machine (REGISTERED -> VALIDATED -> AVAILABLE -> ASSIGNED
 *     -> EXECUTING -> REVIEW -> COMPLETED, plus BLOCKED/FAILED/CANCELLED/DISABLED)
 *   - explicit permission enforcement (prepare vs execute; no inheritance)
 *   - skill resolution against the existing skill registry
 *   - auditable event log
 *
 * This module is read-only with respect to the registry file. It grants no
 * execution capability: every 'execute' action is denied unless an explicit
 * human authorization token is supplied to authorizeExecute().
 */

const { readFileSync } = require('node:fs');
const { resolve, dirname, sep } = require('node:path');

// Paths are computed lazily: __dirname does not exist in the Worker bundle,
// and the Worker injects bundled registries instead of reading files.
function registryRoot() {
  return resolve(__dirname, '../../../agent-skills');
}
function agentRegistryPath() {
  return resolve(registryRoot(), 'agent-registry.json');
}
function skillRegistryPath() {
  return resolve(registryRoot(), 'registry.json');
}

const LIFECYCLE_STATES = [
  'REGISTERED', 'VALIDATED', 'AVAILABLE', 'ASSIGNED', 'EXECUTING',
  'REVIEW', 'COMPLETED', 'BLOCKED', 'FAILED', 'CANCELLED', 'DISABLED',
];

const ALLOWED_TRANSITIONS = {
  REGISTERED: ['VALIDATED', 'BLOCKED', 'DISABLED'],
  VALIDATED: ['AVAILABLE', 'BLOCKED', 'DISABLED'],
  AVAILABLE: ['ASSIGNED', 'BLOCKED', 'DISABLED'],
  ASSIGNED: ['EXECUTING', 'BLOCKED', 'CANCELLED'],
  EXECUTING: ['REVIEW', 'FAILED', 'BLOCKED', 'CANCELLED'],
  REVIEW: ['COMPLETED', 'FAILED', 'BLOCKED'],
  COMPLETED: [],
  BLOCKED: ['AVAILABLE', 'CANCELLED', 'DISABLED'],
  FAILED: ['AVAILABLE', 'CANCELLED', 'DISABLED'],
  CANCELLED: [],
  DISABLED: ['AVAILABLE'],
};

const REQUIRED_AGENT_FIELDS = [
  'id', 'name', 'version', 'description', 'mission', 'parent', 'domain',
  'responsibilities', 'capabilities', 'skills', 'tools', 'integrations',
  'permissions', 'memory_policy', 'input_schema', 'output_schema',
  'routing_rules', 'dependencies', 'failure_policy', 'evaluation',
  'status', 'owner', 'created_at', 'updated_at',
];

const PREPARE_ACTIONS = ['analyze', 'design', 'draft', 'implement_in_branch', 'test', 'review', 'prepare_pull_request'];
const EXECUTE_ACTIONS = ['merge', 'publish', 'deploy_production', 'delete_data', 'change_credentials', 'change_permissions', 'irreversible_infrastructure'];

class AgentEcosystemError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AgentEcosystemError';
    this.code = code;
    this.status = status;
  }
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function loadAgentRegistry() {
  return loadJson(agentRegistryPath());
}

function loadSkillRegistry() {
  return loadJson(skillRegistryPath());
}

function validateAgent(agent, { skillIds } = {}) {
  const errors = [];
  if (!agent || typeof agent !== 'object') return ['agent must be an object'];
  for (const field of REQUIRED_AGENT_FIELDS) {
    if (!(field in agent)) errors.push(`missing required field: ${field}`);
  }
  if (typeof agent.id !== 'string' || !/^[a-z0-9_]+$/.test(agent.id)) errors.push('id must be lowercase snake_case');
  if (typeof agent.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(agent.version)) errors.push('version must be semver');
  if (!LIFECYCLE_STATES.includes(agent.status) && !['VERIFIED', 'PARTIALLY_VERIFIED', 'CONFIGURED', 'DOCUMENTED', 'PROPOSED', 'BLOCKED', 'FAILED'].includes(agent.status)) {
    errors.push(`unknown status: ${agent.status}`);
  }
  if (agent.permissions) {
    const p = agent.permissions;
    if (!Array.isArray(p.prepare) || !Array.isArray(p.execute)) errors.push('permissions.prepare and permissions.execute must be arrays');
    for (const a of p.prepare || []) if (!PREPARE_ACTIONS.includes(a)) errors.push(`unknown prepare action: ${a}`);
    for (const a of p.execute || []) if (!EXECUTE_ACTIONS.includes(a)) errors.push(`unknown execute action: ${a}`);
  }
  if (skillIds && Array.isArray(agent.skills)) {
    for (const s of agent.skills) if (!skillIds.has(s)) errors.push(`unresolved skill: ${s}`);
  }
  return errors;
}

function validateRegistry(registry = loadAgentRegistry()) {
  const errors = [];
  const skillIds = new Set((loadSkillRegistry().skills || []).map((s) => s.id));
  const seen = new Set();
  for (const agent of registry.agents || []) {
    if (seen.has(agent.id)) errors.push(`duplicate agent id: ${agent.id}`);
    seen.add(agent.id);
    for (const e of validateAgent(agent, { skillIds })) errors.push(`${agent.id}: ${e}`);
  }
  for (const agent of registry.agents || []) {
    if (agent.parent && !seen.has(agent.parent)) errors.push(`${agent.id}: unknown parent ${agent.parent}`);
    for (const dep of agent.dependencies || []) if (!seen.has(dep)) errors.push(`${agent.id}: unknown dependency ${dep}`);
  }
  return { valid: errors.length === 0, errors, agentCount: (registry.agents || []).length };
}

function getAgent(id, registry = loadAgentRegistry()) {
  const agent = (registry.agents || []).find((a) => a.id === id);
  if (!agent) throw new AgentEcosystemError('UNKNOWN_AGENT', `Unknown agent: ${id}`, 404);
  return agent;
}

function canTransition(from, to) {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}

function transition(agent, to) {
  if (!LIFECYCLE_STATES.includes(to)) throw new AgentEcosystemError('UNKNOWN_STATE', `Unknown lifecycle state: ${to}`);
  if (!canTransition(agent.status, to)) {
    throw new AgentEcosystemError('INVALID_TRANSITION', `Cannot transition ${agent.id} from ${agent.status} to ${to}`);
  }
  return { ...agent, status: to, updated_at: new Date().toISOString() };
}

function checkPermission(agent, action) {
  if (PREPARE_ACTIONS.includes(action)) {
    return (agent.permissions?.prepare || []).includes(action);
  }
  if (EXECUTE_ACTIONS.includes(action)) {
    // Execute actions are never granted by the registry alone; they require
    // explicit human authorization at the call site (authorizeExecute).
    return false;
  }
  return false;
}

function authorizeExecute(agent, action, authorization) {
  if (!EXECUTE_ACTIONS.includes(action)) throw new AgentEcosystemError('UNKNOWN_ACTION', `Unknown execute action: ${action}`);
  if (!(agent.permissions?.execute || []).includes(action)) {
    throw new AgentEcosystemError('PERMISSION_DENIED', `${agent.id} is not permitted to execute ${action}`, 403);
  }
  if (!authorization || authorization.approved !== true || !authorization.approvedBy) {
    throw new AgentEcosystemError('AUTHORIZATION_REQUIRED', `Explicit human authorization is required to execute ${action}`, 403);
  }
  return { allowed: true, action, approvedBy: authorization.approvedBy, at: new Date().toISOString() };
}

function createAuditLog() {
  const events = [];
  return {
    record(event) {
      events.push({ ...event, at: new Date().toISOString() });
      return events[events.length - 1];
    },
    list() { return events.slice(); },
  };
}

function resolveSkill(skillId, registry = loadSkillRegistry()) {
  const skill = (registry.skills || []).find((s) => s.id === skillId);
  if (!skill) throw new AgentEcosystemError('UNKNOWN_SKILL', `Unknown skill: ${skillId}`, 404);
  return {
    skill,
    // The file path is resolved lazily: metadata consumers (adapter planning)
    // never touch the filesystem, and __dirname does not exist in the Worker
    // bundle. Accessing .file keeps the Node path-escape validation.
    get file() {
      const root = registryRoot();
      const file = resolve(root, skill.file);
      if (!file.startsWith(`${root}${sep}`)) throw new AgentEcosystemError('PATH_ESCAPE', 'Skill path escaped registry root', 400);
      return file;
    },
  };
}

module.exports = {
  AgentEcosystemError,
  LIFECYCLE_STATES,
  ALLOWED_TRANSITIONS,
  PREPARE_ACTIONS,
  EXECUTE_ACTIONS,
  REQUIRED_AGENT_FIELDS,
  loadAgentRegistry,
  loadSkillRegistry,
  validateAgent,
  validateRegistry,
  getAgent,
  canTransition,
  transition,
  checkPermission,
  authorizeExecute,
  createAuditLog,
  resolveSkill,
};
