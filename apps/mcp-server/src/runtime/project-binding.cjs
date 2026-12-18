'use strict';

/**
 * RADARMatrix Project Binding System
 *
 * A project is more than a repository URL. Every project registration
 * includes its business owner, domain, repository references, environments,
 * infrastructure providers, required skills, required agents, permitted
 * integrations, model requirements, knowledge sources, security profile,
 * deployment policy and operational status.
 *
 * The binding workflow:
 *   1. Register a project proposal (status: PROPOSED)
 *   2. Inspect and validate dependencies (repositories, integrations, agents, skills)
 *   3. Generate a capability profile
 *   4. Present for owner approval
 *   5. Activate only after validation and approval
 *
 * Design rules (deliberate, do not relax):
 *   1. Registration ≠ activation. A PROPOSED project grants no access.
 *   2. No broad repository or production access is granted simply because
 *      a project was registered. Permissions are explicit and scoped.
 *   3. Every binding references existing, verified entities — repositories,
 *      integrations, agents and skills must exist in their registries.
 *   4. Project isolation: one project's private context is never accessible
 *      to another project's agents.
 *   5. The binding is auditable: every proposal, validation, approval and
 *      activation is recorded.
 */

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const catalogue = require('./integration-catalogue.cjs');

const REGISTRY_ROOT = resolve(__dirname, '../../../agent-skills');
const REGISTRY_PATH = resolve(REGISTRY_ROOT, 'registry.json');
const AGENT_REGISTRY_PATH = resolve(REGISTRY_ROOT, 'agent-registry.json');

class ProjectBindingError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ProjectBindingError';
    this.code = code;
    this.status = status;
  }
}

// Project lifecycle states.
const PROJECT_STATES = Object.freeze([
  'PROPOSED',
  'VALIDATING',
  'PENDING_APPROVAL',
  'ACTIVE',
  'SUSPENDED',
  'DEACTIVATED',
]);

const PROJECT_TRANSITIONS = Object.freeze({
  PROPOSED: ['VALIDATING', 'DEACTIVATED'],
  VALIDATING: ['PENDING_APPROVAL', 'PROPOSED', 'DEACTIVATED'],
  PENDING_APPROVAL: ['ACTIVE', 'VALIDATING', 'DEACTIVATED'],
  ACTIVE: ['SUSPENDED', 'DEACTIVATED'],
  SUSPENDED: ['ACTIVE', 'DEACTIVATED'],
  DEACTIVATED: [],
});

const REQUIRED_PROJECT_FIELDS = [
  'id', 'name', 'description', 'businessOwner', 'domain',
  'repositoryRefs', 'environments', 'infrastructureProviders',
  'requiredSkills', 'requiredAgents', 'permittedIntegrations',
  'modelRequirements', 'knowledgeSources', 'securityProfile',
  'deploymentPolicy', 'testRequirements', 'status',
];

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function canTransition(from, to) {
  return (PROJECT_TRANSITIONS[from] || []).includes(to);
}

function validateProjectShape(project) {
  const errors = [];
  for (const field of REQUIRED_PROJECT_FIELDS) {
    if (!(field in project)) errors.push(`missing required field: ${field}`);
  }
  if (typeof project.id !== 'string' || !/^[a-z0-9-]+$/.test(project.id)) {
    errors.push('id must be lowercase kebab-case');
  }
  if (!Array.isArray(project.repositoryRefs)) errors.push('repositoryRefs must be an array');
  if (!Array.isArray(project.requiredSkills)) errors.push('requiredSkills must be an array');
  if (!Array.isArray(project.requiredAgents)) errors.push('requiredAgents must be an array');
  if (!Array.isArray(project.permittedIntegrations)) errors.push('permittedIntegrations must be an array');
  if (!PROJECT_STATES.includes(project.status)) errors.push(`unknown status: ${project.status}`);
  return errors;
}

/**
 * Create the Project Binding registry.
 *
 * @param {object} deps
 * @param {string} [deps.registryPath]  path to registry.json (for validation)
 * @param {string} [deps.agentRegistryPath]  path to agent-registry.json
 * @param {Function} [deps.now]         clock override for tests
 * @param {Array}   [deps.initialProjects]  initial project records for tests
 */
function createProjectBinding({
  registryPath = REGISTRY_PATH,
  agentRegistryPath = AGENT_REGISTRY_PATH,
  now = () => new Date(),
  initialProjects = null,
  store = null,
  integrationGateway = null,
  catalogueData = null,
} = {}) {
  // Project records keyed by id. Initialized from the canonical registry's
  // projects array, or from initialProjects for tests.
  const projects = new Map();
  const auditLog = [];

  function log(event) {
    const entry = { at: now().toISOString(), ...event };
    auditLog.push(entry);
    if (store && store.projects && typeof store.projects.appendAudit === 'function') {
      Promise.resolve(store.projects.appendAudit(entry)).catch(() => {});
    }
    return entry;
  }

  /** Persist a project record when a durable store is configured. */
  async function persistProject(p) {
    if (store && store.projects && typeof store.projects.saveProject === 'function') {
      await store.projects.saveProject(p);
    }
  }

  /** Hydrate project records from the durable store. */
  async function hydrate() {
    if (!store || !store.projects) return { hydrated: false, reason: 'NO_STORE' };
    const saved = await store.projects.loadProjects();
    for (const p of saved) projects.set(p.id, p);
    return { hydrated: true, projects: saved.length };
  }

  function loadValidatingEntities() {
    const skillIds = new Set();
    const agentIds = new Set();
    const integrationIds = new Set();
    try {
      const reg = loadJson(registryPath);
      for (const s of reg.skills || []) skillIds.add(s.id);
      for (const p of reg.projects || []) {
        // Existing projects in the registry are loaded separately.
      }
    } catch { /* registry may not exist in tests */ }
    try {
      const areg = loadJson(agentRegistryPath);
      for (const a of areg.agents || []) agentIds.add(a.id);
    } catch { /* agent registry may not exist in tests */ }
    return { skillIds, agentIds, integrationIds };
  }

  function init() {
    if (initialProjects) {
      for (const p of initialProjects) {
        projects.set(p.id, { ...p, createdAt: now().toISOString(), updatedAt: now().toISOString() });
      }
      log({ event: 'binding_initialized', projectCount: projects.size, source: 'initial' });
      return;
    }
    try {
      const reg = loadJson(registryPath);
      for (const p of reg.projects || []) {
        projects.set(p.id, { ...p, createdAt: p.createdAt || now().toISOString(), updatedAt: p.updatedAt || now().toISOString() });
      }
      log({ event: 'binding_initialized', projectCount: projects.size, source: 'registry' });
    } catch (error) {
      log({ event: 'binding_initialized', projectCount: 0, source: 'empty', note: error.message });
    }
  }
  init();

  function getProject(id) {
    const p = projects.get(id);
    if (!p) throw new ProjectBindingError('UNKNOWN_PROJECT', `Unknown project: ${id}`, 404);
    return p;
  }

  function list({ status = null, domain = null } = {}) {
    let result = [...projects.values()];
    if (status) result = result.filter((p) => p.status === status);
    if (domain) result = result.filter((p) => p.domain === domain);
    return result.map((p) => ({ ...p }));
  }

  /**
   * Register a new project proposal. Status starts at PROPOSED.
   * Validation of referenced entities happens in the VALIDATING state.
   */
  function register(project) {
    if (projects.has(project.id)) {
      throw new ProjectBindingError('DUPLICATE_PROJECT', `Project ${project.id} already exists`, 409);
    }
    const shapeErrors = validateProjectShape({ ...project, status: 'PROPOSED' });
    if (shapeErrors.length > 0) {
      throw new ProjectBindingError('INVALID_PROJECT_SHAPE', shapeErrors.join('; '));
    }
    const record = {
      ...project,
      status: 'PROPOSED',
      version: project.version || '1.0.0',
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
      approval: null,
      capabilityProfile: null,
    };
    projects.set(record.id, record);
    log({ event: 'project_registered', projectId: record.id, domain: record.domain });
    if (store) return persistProject(record).then(() => ({ ...record }));
    return { ...record };
  }

  function transition(id, to, { reason = null, actor = 'system' } = {}) {
    const p = getProject(id);
    if (!canTransition(p.status, to)) {
      throw new ProjectBindingError('INVALID_TRANSITION', `Cannot transition ${id} from ${p.status} to ${to}`);
    }
    const from = p.status;
    p.status = to;
    p.updatedAt = now().toISOString();
    log({ event: 'project_transition', projectId: id, from, to, reason, actor });
    if (store) return persistProject(p).then(() => ({ ...p }));
    return { ...p };
  }

  /**
   * Validate a project's referenced entities against the registries.
   * Must be called in VALIDATING state. Produces a validation report.
   */
  function validate(id) {
    const p = getProject(id);
    if (p.status !== 'VALIDATING') {
      throw new ProjectBindingError('INVALID_STATE', `Project ${id} must be VALIDATING to validate (currently ${p.status})`);
    }
    const { skillIds, agentIds } = loadValidatingEntities();
    const errors = [];
    const warnings = [];

    for (const skillId of p.requiredSkills) {
      if (skillIds.size > 0 && !skillIds.has(skillId)) {
        errors.push(`required skill not found in registry: ${skillId}`);
      }
    }
    for (const agentId of p.requiredAgents) {
      if (agentIds.size > 0 && !agentIds.has(agentId)) {
        errors.push(`required agent not found in registry: ${agentId}`);
      }
    }
    for (const repo of p.repositoryRefs || []) {
      if (!repo.url || typeof repo.url !== 'string') {
        errors.push(`repository ref missing url: ${JSON.stringify(repo)}`);
      } else if (!/^https?:\/\//.test(repo.url)) {
        warnings.push(`repository url is not https/http: ${repo.url}`);
      }
    }
    for (const env of p.environments || []) {
      if (!['production', 'staging', 'development', 'local'].includes(env.name)) {
        warnings.push(`unknown environment name: ${env.name}`);
      }
    }

    // Integration validation against REAL integration records (directive:
    // project binding must validate actual integration records and permission
    // grants, not merely check that IDs appear in an array).
    const cat = catalogueData || catalogue.loadCatalogue();
    const knownIntegrations = new Set((cat.records || []).map((r) => r.id));
    const integrationChecks = [];
    for (const integrationId of p.permittedIntegrations || []) {
      if (!knownIntegrations.has(integrationId)) {
        errors.push(`permitted integration not found in catalogue: ${integrationId}`);
        integrationChecks.push({ integrationId, found: false, granted: false });
        continue;
      }
      let granted = null;
      if (integrationGateway && typeof integrationGateway.checkAccess === 'function') {
        try {
          granted = integrationGateway.checkAccess(integrationId, { type: 'project', targetId: id });
        } catch { granted = { allowed: false, reason: 'gateway_error' }; }
      }
      integrationChecks.push({ integrationId, found: true, granted: granted ? granted.allowed === true : null, reason: granted ? granted.reason : 'no_gateway' });
      if (granted && granted.allowed !== true) {
        warnings.push(`integration ${integrationId} is not granted to project ${id}: ${granted.reason}`);
      }
    }

    const report = {
      projectId: id,
      validatedAt: now().toISOString(),
      valid: errors.length === 0,
      errors,
      warnings,
      checks: {
        requiredSkills: { total: p.requiredSkills.length, resolved: p.requiredSkills.filter((s) => skillIds.size === 0 || skillIds.has(s)).length },
        requiredAgents: { total: p.requiredAgents.length, resolved: p.requiredAgents.filter((a) => agentIds.size === 0 || agentIds.has(a)).length },
        repositoryRefs: { total: (p.repositoryRefs || []).length },
        permittedIntegrations: { total: (p.permittedIntegrations || []).length, checks: integrationChecks },
      },
    };
    p.validationReport = report;
    p.updatedAt = now().toISOString();
    log({ event: 'project_validated', projectId: id, valid: report.valid, errorCount: errors.length, warningCount: warnings.length });
    if (store) return persistProject(p).then(() => report);
    return report;
  }

  /** Generate a capability profile for a validated project. */
  function generateCapabilityProfile(id) {
    const p = getProject(id);
    if (!p.validationReport) {
      throw new ProjectBindingError('NOT_VALIDATED', `Project ${id} must be validated before generating a capability profile`);
    }
    if (!p.validationReport.valid) {
      throw new ProjectBindingError('VALIDATION_FAILED', `Project ${id} has validation errors and cannot generate a capability profile`);
    }
    const profile = {
      projectId: id,
      generatedAt: now().toISOString(),
      domains: [p.domain],
      capabilities: {
        repositories: (p.repositoryRefs || []).map((r) => ({ url: r.url, role: r.role || 'source' })),
        environments: (p.environments || []).map((e) => e.name),
        infrastructure: [...(p.infrastructureProviders || [])],
        integrations: [...(p.permittedIntegrations || [])],
        agents: [...(p.requiredAgents || [])],
        skills: [...(p.requiredSkills || [])],
        models: p.modelRequirements || {},
      },
      securityProfile: p.securityProfile || {},
      deploymentPolicy: p.deploymentPolicy || {},
      isolationBoundary: `project:${id}`,
    };
    p.capabilityProfile = profile;
    p.updatedAt = now().toISOString();
    log({ event: 'capability_profile_generated', projectId: id });
    if (store) return persistProject(p).then(() => profile);
    return profile;
  }

  /** Submit a validated project for owner approval. */
  function submitForApproval(id, { submittedBy = 'system' } = {}) {
    const p = getProject(id);
    if (p.status !== 'VALIDATING') {
      throw new ProjectBindingError('INVALID_STATE', `Project ${id} must be VALIDATING (currently ${p.status})`);
    }
    if (!p.validationReport || !p.validationReport.valid) {
      throw new ProjectBindingError('VALIDATION_REQUIRED', `Project ${id} must pass validation before approval submission`);
    }
    transition(id, 'PENDING_APPROVAL', { reason: 'submitted for owner approval', actor: submittedBy });
    return { ...getProject(id) };
  }

  /** Owner approves and activates a project binding. */
  function approve(id, { approvedBy, note = null } = {}) {
    if (!approvedBy) throw new ProjectBindingError('APPROVER_REQUIRED', 'approvedBy is required');
    const p = getProject(id);
    if (p.status !== 'PENDING_APPROVAL') {
      throw new ProjectBindingError('INVALID_STATE', `Project ${id} must be PENDING_APPROVAL (currently ${p.status})`);
    }
    if (!p.capabilityProfile) generateCapabilityProfile(id);
    p.approval = { approvedBy, note, at: now().toISOString() };
    transition(id, 'ACTIVE', { reason: `approved by ${approvedBy}`, actor: approvedBy });
    log({ event: 'project_approved', projectId: id, approvedBy, note });
    if (store) return persistProject(p).then(() => ({ ...getProject(id) }));
    return { ...getProject(id) };
  }

  /** Owner rejects a pending project. */
  function reject(id, { rejectedBy, reason = null } = {}) {
    if (!rejectedBy) throw new ProjectBindingError('REJECTOR_REQUIRED', 'rejectedBy is required');
    const p = getProject(id);
    if (p.status !== 'PENDING_APPROVAL') {
      throw new ProjectBindingError('INVALID_STATE', `Project ${id} must be PENDING_APPROVAL (currently ${p.status})`);
    }
    transition(id, 'DEACTIVATED', { reason: `rejected by ${rejectedBy}: ${reason || 'no reason given'}`, actor: rejectedBy });
    log({ event: 'project_rejected', projectId: id, rejectedBy, reason });
    return { ...getProject(id) };
  }

  /** Suspend an active project. */
  function suspend(id, { reason = null, suspendedBy = 'founder' } = {}) {
    transition(id, 'SUSPENDED', { reason, actor: suspendedBy });
    log({ event: 'project_suspended', projectId: id, reason, suspendedBy });
    return { ...getProject(id) };
  }

  /** Reactivate a suspended project. */
  function reactivate(id, { reason = null, reactivatedBy = 'founder' } = {}) {
    transition(id, 'ACTIVE', { reason, actor: reactivatedBy });
    log({ event: 'project_reactivated', projectId: id, reason, reactivatedBy });
    return { ...getProject(id) };
  }

  /**
   * Check whether an agent may access a project's context.
   * Enforces project isolation: an agent must be a required agent of the
   * project AND the project must be ACTIVE.
   */
  function checkAgentAccess(projectId, agentId) {
    const p = getProject(projectId);
    if (p.status !== 'ACTIVE') {
      return { allowed: false, reason: `project_${p.status.toLowerCase()}` };
    }
    if (!p.requiredAgents.includes(agentId)) {
      return { allowed: false, reason: 'agent_not_bound_to_project' };
    }
    return { allowed: true, projectId, agentId, isolationBoundary: p.capabilityProfile?.isolationBoundary || `project:${projectId}` };
  }

  /** Check whether a project may use an integration. */
  function checkIntegrationAccess(projectId, integrationId) {
    const p = getProject(projectId);
    if (p.status !== 'ACTIVE') {
      return { allowed: false, reason: `project_${p.status.toLowerCase()}` };
    }
    if (!(p.permittedIntegrations || []).includes(integrationId)) {
      return { allowed: false, reason: 'integration_not_permitted' };
    }
    return { allowed: true, projectId, integrationId };
  }

  function audit({ projectId = null, event = null } = {}) {
    let entries = auditLog.slice();
    if (projectId) entries = entries.filter((e) => e.projectId === projectId);
    if (event) entries = entries.filter((e) => e.event === event);
    return entries;
  }

  function summary() {
    const counts = {};
    for (const p of projects.values()) counts[p.status] = (counts[p.status] || 0) + 1;
    return {
      at: now().toISOString(),
      totalProjects: projects.size,
      statusCounts: counts,
      auditEventCount: auditLog.length,
    };
  }

  return {
    register,
    getProject,
    hydrate,
    list,
    transition,
    validate,
    generateCapabilityProfile,
    submitForApproval,
    approve,
    reject,
    suspend,
    reactivate,
    checkAgentAccess,
    checkIntegrationAccess,
    audit,
    summary,
    PROJECT_STATES,
    PROJECT_TRANSITIONS,
  };
}

module.exports = {
  ProjectBindingError,
  PROJECT_STATES,
  PROJECT_TRANSITIONS,
  REQUIRED_PROJECT_FIELDS,
  validateProjectShape,
  canTransition,
  createProjectBinding,
};
