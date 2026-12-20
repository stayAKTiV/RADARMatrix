'use strict';

/**
 * RADARMatrix Project Intelligence (read-only)
 *
 * Turns the canonical project catalogue (apps/agent-skills/registry.json ->
 * projects) into a usable, evidence-gated intelligence service. It reuses the
 * existing registry loaders and the existing project-binding module; it does
 * NOT create a competing project system and it never mutates a registry.
 *
 * Design rules (deliberate, do not relax):
 *   1. READ-ONLY. No function here writes a registry, queue or permission.
 *   2. EVIDENCE-GATED STATES. A project is never reported as IMPLEMENTED,
 *      TESTED, CONNECTED, DEPLOYED or VERIFIED unless the record carries
 *      matching evidence. Without evidence the state is downgraded to
 *      UNKNOWN (or the declared non-promoted state) with an explicit reason.
 *   3. HONEST RELATIONSHIPS. Agent, skill and integration relationships are
 *      resolved against the real registries. An unresolved reference is
 *      reported as a gap, never silently dropped.
 *   4. NO FABRICATION. Missing inputs (e.g. GitHub data) are reported as
 *      unavailable, never as healthy.
 */

const eco = require('./agent-ecosystem.cjs');
const catalogue = require('./integration-catalogue.cjs');
const workforce = require('./agent-workforce.cjs');
const routing = require('./agent-routing.cjs');

// Injected data (Worker bundle / tests): when set, no filesystem access is
// performed. The Worker composition root injects the bundled registries.
let injected = null;
function setProjectIntelligenceData(data = null) {
  injected = data;
}

function loadRoutingRegistry() {
  if (injected && injected.routingRegistry) return injected.routingRegistry;
  return eco.loadSkillRegistry();
}
function loadAgentRegistry() {
  if (injected && injected.agentRegistry) return injected.agentRegistry;
  return eco.loadAgentRegistry();
}
function loadWorkforceMap() {
  if (injected && injected.workforceMap) return injected.workforceMap;
  return workforce.loadWorkforceMap();
}
function loadIntegrationCatalogue() {
  if (injected && injected.integrationCatalogue) return injected.integrationCatalogue;
  return catalogue.loadCatalogue();
}

/** The status vocabulary the Control Centre must distinguish. */
const STATUS_VOCABULARY = Object.freeze([
  'DEMO', 'LOCAL', 'PLANNED', 'IMPLEMENTED', 'TESTED', 'CONNECTED',
  'AUTHORIZED', 'DEPLOYED', 'VERIFIED', 'BLOCKED', 'UNKNOWN',
]);

/** States that require evidence before they may be reported. */
const EVIDENCE_GATED_STATES = Object.freeze([
  'IMPLEMENTED', 'TESTED', 'CONNECTED', 'DEPLOYED', 'VERIFIED',
]);

/** Evidence kinds accepted for each gated state. A kind match alone is never sufficient. */
const EVIDENCE_REQUIREMENTS = Object.freeze({
  IMPLEMENTED: ['implementation', 'commit', 'pull_request'],
  TESTED: ['test', 'ci_run'],
  CONNECTED: ['connection', 'integration_check'],
  DEPLOYED: ['deployment', 'release'],
  VERIFIED: ['verification'],
});

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validTimestamp(value) {
  return hasText(value) && Number.isFinite(Date.parse(value));
}

function validCommitSha(value) {
  return typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
}

/** Validate the result and provenance, not just the evidence label. */
function validateEvidenceRecord(state, item) {
  if (!item || typeof item !== 'object') return { valid: false, reason: 'evidence record is not an object' };
  // A complete-looking record is still only a claim until a trusted
  // server-side adapter attests that it checked the upstream source.
  if (item.sourceVerified !== true || !hasText(item.verifiedBy) || !validTimestamp(item.verifiedAt)) {
    return { valid: false, reason: 'trusted source attestation is required (sourceVerified, verifiedBy and verifiedAt)' };
  }
  if (state === 'IMPLEMENTED') {
    if (item.kind === 'pull_request') {
      const valid = item.merged === true && hasText(item.repository)
        && validCommitSha(item.mergeCommitSha) && validTimestamp(item.mergedAt);
      return { valid, reason: valid ? null : 'merged PR evidence requires repository, merged=true, mergeCommitSha and mergedAt' };
    }
    const valid = ['implementation', 'commit'].includes(item.kind)
      && hasText(item.repository) && validCommitSha(item.commitSha)
      && validTimestamp(item.recordedAt);
    return { valid, reason: valid ? null : 'implementation evidence requires repository, 40-character commitSha and recordedAt' };
  }
  if (state === 'TESTED') {
    const valid = ['test', 'ci_run'].includes(item.kind)
      && hasText(item.runId) && item.conclusion === 'success'
      && validCommitSha(item.commitSha) && validTimestamp(item.completedAt);
    return { valid, reason: valid ? null : 'test evidence requires runId, successful conclusion, commitSha and completedAt' };
  }
  if (state === 'CONNECTED') {
    const valid = ['connection', 'integration_check'].includes(item.kind)
      && hasText(item.provider) && ['connected', 'operational'].includes(item.status)
      && validTimestamp(item.checkedAt);
    return { valid, reason: valid ? null : 'connection evidence requires provider, connected/operational status and checkedAt' };
  }
  if (state === 'DEPLOYED') {
    const valid = ['deployment', 'release'].includes(item.kind)
      && hasText(item.environment) && item.status === 'success'
      && validCommitSha(item.commitSha) && validTimestamp(item.deployedAt);
    return { valid, reason: valid ? null : 'deployment evidence requires environment, successful status, commitSha and deployedAt' };
  }
  if (state === 'VERIFIED') {
    const valid = item.kind === 'verification' && item.independent === true
      && item.checksPassed === true && hasText(item.verifier)
      && validTimestamp(item.verifiedAt);
    return { valid, reason: valid ? null : 'verification evidence requires independent=true, checksPassed=true, verifier and verifiedAt' };
  }
  return { valid: false, reason: 'unsupported evidence state' };
}

class ProjectIntelligenceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ProjectIntelligenceError';
    this.code = code;
    this.status = status;
  }
}

function projectsOf(registry) {
  return Array.isArray(registry.projects) ? registry.projects : [];
}

function findProject(registry, id) {
  return projectsOf(registry).find((p) => p.id === id) || null;
}

/**
 * Evidence-gated delivery state.
 *
 * Returns { state, declaredState, gated, reason, evidence }.
 * A declared gated state without matching evidence is downgraded to UNKNOWN.
 */
function evidenceGatedState(project) {
  const declared = project.deliveryState || 'UNKNOWN';
  const evidence = Array.isArray(project.evidence) ? project.evidence : [];
  if (!EVIDENCE_GATED_STATES.includes(declared)) {
    return { state: declared, declaredState: declared, gated: false, reason: null, evidence, evidenceValidation: [] };
  }
  const required = EVIDENCE_REQUIREMENTS[declared] || [];
  const evaluated = evidence.map((item) => {
    const result = required.includes(item && item.kind)
      ? validateEvidenceRecord(declared, item)
      : { valid: false, reason: 'evidence kind does not support the declared state' };
    return { kind: item && item.kind || null, ref: item && item.ref || null, valid: result.valid, reason: result.reason };
  });
  const matched = evaluated.some((item) => item.valid);
  if (!matched) {
    return {
      state: 'UNKNOWN',
      declaredState: declared,
      gated: true,
      reason: `declared ${declared} without valid supporting evidence (${required.join(' or ')})`,
      evidence,
      evidenceValidation: evaluated,
    };
  }
  return { state: declared, declaredState: declared, gated: true, reason: null, evidence, evidenceValidation: evaluated };
}

/** Repository verification summary for a project. */
function repositorySummary(project) {
  const repos = Array.isArray(project.relatedRepositories) ? project.relatedRepositories : [];
  return repos.map((r) => ({
    repository: r.repository || null,
    role: r.role || null,
    verificationState: r.verificationState || 'DISCOVERED_UNVERIFIED',
    verifiedRef: r.verifiedRef || null,
    verifiedCommit: r.verifiedCommit || null,
    confirmed: r.verificationState === 'VERIFIED',
    note: r.note || null,
  }));
}

/** Resolve agents, skills and integrations for a project against real registries. */
function resolveRelations(project, { agentRegistry, routingRegistry, catalogueData, workforceMap } = {}) {
  const agents = new Map((agentRegistry.agents || []).map((a) => [a.id, a]));
  const skills = new Map((routingRegistry.skills || []).map((s) => [s.id, s]));
  const integrations = new Map((catalogueData.records || []).map((r) => [r.id, r]));

  const relatedAgentIds = Array.isArray(project.relatedAgents) ? project.relatedAgents : [];
  const resolvedAgents = relatedAgentIds.map((id) => {
    const agent = agents.get(id);
    if (!agent) return { id, resolved: false, status: null, name: null, departmentId: null, skills: [] };
    const profile = (workforceMap.agentProfiles || {})[id] || {};
    return {
      id,
      resolved: true,
      name: agent.name || null,
      status: agent.status || null,
      departmentId: profile.departmentId || null,
      skills: (agent.skills || []).map((sid) => ({ id: sid, resolved: skills.has(sid), name: skills.get(sid)?.name || null })),
      integrations: agent.integrations || [],
    };
  });

  // Skills: the project's own skillId plus every skill required by its agents.
  const skillIds = new Set();
  if (project.skillId) skillIds.add(project.skillId);
  for (const a of resolvedAgents) for (const s of a.skills) skillIds.add(s.id);
  const resolvedSkills = [...skillIds].map((id) => ({
    id,
    resolved: skills.has(id),
    name: skills.get(id)?.name || null,
    validationStatus: skills.get(id)?.validationStatus || null,
  }));

  // Integrations: declared on the project, plus those declared by its agents.
  const integrationIds = new Set(Array.isArray(project.permittedIntegrations) ? project.permittedIntegrations : []);
  for (const a of resolvedAgents) for (const i of a.integrations || []) integrationIds.add(i);
  const resolvedIntegrations = [...integrationIds].map((id) => {
    const record = integrations.get(id);
    const availability = record ? catalogue.availabilityReport(record) : null;
    const connectionState = availability ? availability.connectionState : 'UNKNOWN';
    let status = 'UNKNOWN_INTEGRATION';
    if (record) {
      if (!record.adapterImplemented || record.discoveryState === 'NOT_IMPLEMENTED') status = 'ADAPTER_NOT_IMPLEMENTED';
      else if (record.authorizationState === 'DENIED') status = 'ACCESS_DENIED';
      else if (record.authorizationState !== 'AUTHORIZED_VERIFIED') status = 'AUTHORIZATION_REQUIRED';
      else if (connectionState === 'AVAILABLE') status = 'OPERATIONAL';
      else if (connectionState === 'UNAVAILABLE') status = 'CONNECTION_FAILED';
      else status = 'CONNECTION_UNKNOWN';
    }
    return {
      id,
      resolved: Boolean(record),
      provider: record?.provider || null,
      category: record?.category || null,
      discoveryState: record?.discoveryState || 'UNKNOWN',
      adapterImplemented: record ? record.adapterImplemented === true : false,
      authorizationState: record?.authorizationState || 'UNKNOWN',
      connectionState,
      status,
      operational: record ? catalogue.isOperational(record) : false,
      availabilityReasons: availability ? availability.reasons : ['integration_not_found'],
    };
  });

  return {
    agents: resolvedAgents,
    skills: resolvedSkills,
    integrations: resolvedIntegrations,
    unresolved: {
      agents: resolvedAgents.filter((a) => !a.resolved).map((a) => a.id),
      skills: resolvedSkills.filter((s) => !s.resolved).map((s) => s.id),
      integrations: resolvedIntegrations.filter((i) => !i.resolved).map((i) => i.id),
    },
  };
}

/** Build the public project view (list/detail share this shape). */
function projectView(project, ctx) {
  const state = evidenceGatedState(project);
  const relations = resolveRelations(project, ctx);
  return {
    id: project.id,
    name: project.name,
    classification: project.classification || null,
    domain: project.domain || null,
    parentOrganisation: project.parentOrganisation || null,
    parentBrand: project.parentBrand || null,
    description: project.description || null,
    version: project.version || null,
    status: project.status || 'REGISTERED',
    deliveryState: state.state,
    declaredDeliveryState: state.declaredState,
    deliveryStateGated: state.gated,
    deliveryStateReason: state.reason,
    repositories: repositorySummary(project),
    relatedAgents: relations.agents,
    relatedSkills: relations.skills,
    relatedIntegrations: relations.integrations,
    unresolvedReferences: relations.unresolved,
    provenance: project.provenance || null,
    knownGaps: project.knownGaps || [],
    roadmap: project.roadmap || [],
    dependencies: project.dependencies || [],
    implementationHistory: project.implementationHistory || [],
    evidence: state.evidence,
    evidenceValidation: state.evidenceValidation || [],
    documentation: project.documentation || [],
    productRequirements: project.productRequirements || [],
  };
}

function context() {
  return {
    routingRegistry: loadRoutingRegistry(),
    agentRegistry: loadAgentRegistry(),
    workforceMap: loadWorkforceMap(),
    catalogueData: loadIntegrationCatalogue(),
  };
}

/** List all registered projects. */
function listProjects({ registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  return projectsOf(reg).map((p) => projectView(p, ctx));
}

/** Retrieve one project by id. Throws UNKNOWN_PROJECT when absent. */
function getProject(id, { registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const project = findProject(reg, id);
  if (!project) throw new ProjectIntelligenceError('UNKNOWN_PROJECT', `Unknown project: ${id}`, 404);
  return projectView(project, ctx);
}

/**
 * Search projects by name, domain, classification and repository.
 * All supplied filters must match (AND). Text matching is case-insensitive.
 */
function searchProjects({ q = null, name = null, domain = null, classification = null, repository = null, registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const needle = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  const qn = needle(q);
  const nn = needle(name);
  const dn = needle(domain);
  const cn = needle(classification);
  const rn = needle(repository);
  return projectsOf(reg)
    .filter((p) => {
      if (nn && !(p.name || '').toLowerCase().includes(nn)) return false;
      if (dn && !(p.domain || '').toLowerCase().includes(dn)) return false;
      if (cn && !(p.classification || '').toLowerCase().includes(cn)) return false;
      if (rn) {
        const repos = (p.relatedRepositories || []).map((r) => (r.repository || '').toLowerCase());
        if (!repos.some((r) => r.includes(rn))) return false;
      }
      if (qn) {
        const haystack = [
          p.id, p.name, p.domain, p.classification, p.description,
          ...(p.relatedRepositories || []).map((r) => r.repository),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(qn)) return false;
      }
      return true;
    })
    .map((p) => projectView(p, ctx));
}

/**
 * Detect catalogue integrity issues:
 *   - duplicate repository bindings across projects
 *   - invalid project references (unknown agent / skill / integration)
 *   - stale or unverified project information
 *   - evidence-gated states declared without evidence
 */
function detectIssues({ registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const projects = projectsOf(reg);
  const issues = [];

  // A repository may legitimately host a primary project plus subprojects,
  // extensions or skill documentation. Only duplicate PRIMARY bindings are
  // integrity conflicts; shared non-primary bindings are not false positives.
  const repoOwners = new Map();
  for (const p of projects) {
    for (const r of p.relatedRepositories || []) {
      if (!r.repository) continue;
      if (!repoOwners.has(r.repository)) repoOwners.set(r.repository, []);
      repoOwners.get(r.repository).push({ projectId: p.id, role: r.role || null, bindingType: r.bindingType || null });
    }
  }
  for (const [repository, owners] of repoOwners) {
    const primaryOwners = owners.filter((owner) => owner.bindingType === 'primary' || owner.role === 'primary_source');
    if (primaryOwners.length > 1) {
      const projectIds = primaryOwners.map((owner) => owner.projectId);
      issues.push({
        kind: 'DUPLICATE_REPOSITORY_BINDING',
        severity: 'warning',
        repository,
        projects: projectIds,
        message: `Repository ${repository} is assigned as the primary source for multiple projects: ${projectIds.join(', ')}`,
      });
    }
  }

  for (const p of projects) {
    const view = projectView(p, ctx);

    // Invalid references.
    for (const id of view.unresolvedReferences.agents) {
      issues.push({ kind: 'UNKNOWN_AGENT_REFERENCE', severity: 'error', projectId: p.id, reference: id, message: `${p.id}: related agent not found in agent registry: ${id}` });
    }
    for (const id of view.unresolvedReferences.skills) {
      issues.push({ kind: 'UNKNOWN_SKILL_REFERENCE', severity: 'error', projectId: p.id, reference: id, message: `${p.id}: skill not found in skill registry: ${id}` });
    }
    for (const id of view.unresolvedReferences.integrations) {
      issues.push({ kind: 'UNKNOWN_INTEGRATION_REFERENCE', severity: 'error', projectId: p.id, reference: id, message: `${p.id}: integration not found in catalogue: ${id}` });
    }

    // Evidence-gated state without evidence.
    if (view.deliveryStateGated && view.deliveryState === 'UNKNOWN') {
      issues.push({ kind: 'UNVERIFIED_DELIVERY_STATE', severity: 'error', projectId: p.id, message: `${p.id}: ${view.deliveryStateReason}` });
    }

    // Unverified repository bindings.
    for (const r of view.repositories) {
      if (!r.confirmed) {
        issues.push({
          kind: 'UNVERIFIED_REPOSITORY',
          severity: 'info',
          projectId: p.id,
          repository: r.repository,
          verificationState: r.verificationState,
          message: `${p.id}: repository ${r.repository} is ${r.verificationState} (not confirmed)`,
        });
      }
    }

    // Stale information: provenance older than 90 days, or missing provenance.
    const registeredAt = p.provenance && p.provenance.registeredAt;
    if (!registeredAt) {
      issues.push({ kind: 'MISSING_PROVENANCE', severity: 'warning', projectId: p.id, message: `${p.id}: no provenance.registeredAt` });
    } else {
      const ageDays = Math.floor((Date.now() - new Date(registeredAt).getTime()) / 86400000);
      if (Number.isFinite(ageDays) && ageDays > 90) {
        issues.push({ kind: 'STALE_PROJECT_RECORD', severity: 'warning', projectId: p.id, ageDays, message: `${p.id}: provenance is ${ageDays} days old` });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    projectCount: projects.length,
    issueCount: issues.length,
    byKind: issues.reduce((acc, i) => { acc[i.kind] = (acc[i.kind] || 0) + 1; return acc; }, {}),
    issues,
  };
}

/**
 * Project-to-agent intelligence: assignments, department ownership, required
 * skill resolution, agent availability and escalation when no qualified agent
 * exists. A PROPOSED agent stays PROPOSED and is never treated as available.
 */
function projectAgentAssignments({ registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const agents = new Map((ctx.agentRegistry.agents || []).map((a) => [a.id, a]));
  const skills = new Map((ctx.routingRegistry.skills || []).map((s) => [s.id, s]));
  const depts = new Map((ctx.workforceMap.directiveDepartments || []).map((d) => [d.id, d]));

  const AVAILABLE_STATES = new Set(['CONFIGURED', 'PARTIALLY_VERIFIED', 'VERIFIED', 'OPERATIONAL']);

  return projectsOf(reg).map((p) => {
    const related = Array.isArray(p.relatedAgents) ? p.relatedAgents : [];
    const assignments = related.map((id) => {
      const agent = agents.get(id);
      if (!agent) return { agentId: id, resolved: false, status: null, available: false, departmentId: null, departmentName: null, skillsResolved: false, unresolvedSkills: [] };
      const profile = (ctx.workforceMap.agentProfiles || {})[id] || {};
      const dept = depts.get(profile.departmentId) || null;
      const unresolvedSkills = (agent.skills || []).filter((s) => !skills.has(s));
      return {
        agentId: id,
        resolved: true,
        name: agent.name || null,
        status: agent.status || null,
        available: AVAILABLE_STATES.has(agent.status),
        departmentId: profile.departmentId || null,
        departmentName: dept?.name || null,
        skillsResolved: unresolvedSkills.length === 0,
        unresolvedSkills,
      };
    });

    const qualified = assignments.filter((a) => a.resolved && a.available && a.skillsResolved);
    const departments = [...new Set(assignments.map((a) => a.departmentId).filter(Boolean))];

    return {
      projectId: p.id,
      projectName: p.name,
      assignments,
      departments: departments.map((id) => ({ id, name: depts.get(id)?.name || null, leadAgentId: depts.get(id)?.leadAgentId || null })),
      qualifiedAgents: qualified.map((a) => a.agentId),
      coverage: qualified.length > 0 ? 'COVERED' : (assignments.length > 0 ? 'ASSIGNED_NOT_AVAILABLE' : 'NO_AGENT_ASSIGNED'),
      escalation: qualified.length > 0 ? null : {
        required: true,
        reason: assignments.length === 0
          ? 'No agent is assigned to this project.'
          : 'Assigned agents are not available (PROPOSED or unresolved skills).',
        recommendedAction: 'Assign a CONFIGURED or VERIFIED agent, or complete the assigned agent requirements before routing work.',
      },
    };
  });
}

/**
 * Route a project task to a qualified specialist. Uses the existing plan-only
 * routing registry, then filters to agents that are actually available for
 * the project. Escalates when no qualified agent exists.
 */
function routeProjectTask(projectId, { goal, category = null, registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const project = findProject(reg, projectId);
  if (!project) throw new ProjectIntelligenceError('UNKNOWN_PROJECT', `Unknown project: ${projectId}`, 404);
  if (typeof goal !== 'string' || !goal.trim()) {
    throw new ProjectIntelligenceError('INVALID_TASK', 'A task goal is required.', 400);
  }

  const assignment = projectAgentAssignments({ registry: reg }).find((a) => a.projectId === projectId);
  const qualified = new Set(assignment.qualifiedAgents);

  // Plan against the routing registry (plan-only; no execution).
  const plan = routing.planTask(goal, category || undefined);
  const routed = (plan.assignments || []).map((a) => ({
    agentId: a.agent.id,
    agentName: a.agent.name,
    category: a.category,
    rationale: a.rationale,
    qualifiedForProject: qualified.has(a.agent.id),
  }));
  const qualifiedRouted = routed.filter((r) => r.qualifiedForProject);

  return {
    projectId,
    goal: goal.trim(),
    planStatus: plan.status,
    routed,
    qualifiedRouted,
    escalation: qualifiedRouted.length > 0 ? null : {
      required: true,
      reason: qualified.size === 0
        ? 'No qualified agent is available for this project.'
        : 'Routed specialists are not qualified for this project; assign a qualified agent.',
      qualifiedAgents: [...qualified],
    },
    independentVerification: {
      required: true,
      note: 'Consequential technical work requires a verifier agent distinct from the executing agent.',
      verifierMustDifferFromExecutor: true,
    },
    execution: { mode: 'plan_only', started: false, sideEffectsPerformed: false },
  };
}

/**
 * Project health report. When a GitHub read-only adapter is supplied, the
 * caller may attach repository observations; without one the report is
 * honestly unavailable for live repository state.
 */
function projectHealthReport({ github = null, registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const projects = projectsOf(reg);
  const issues = detectIssues({ registry: reg });
  const assignments = projectAgentAssignments({ registry: reg });

  return {
    generatedAt: new Date().toISOString(),
    github: github
      ? { available: true, adapter: github.id || 'github_readonly', status: github.status || 'unknown' }
      : { available: false, reason: 'NO_GITHUB_ADAPTER_SUPPLIED', note: 'Live repository state requires the authorised GitHub read-only adapter; nothing is fabricated.' },
    projects: projects.map((p) => {
      const view = projectView(p, ctx);
      const assignment = assignments.find((a) => a.projectId === p.id);
      return {
        projectId: p.id,
        name: p.name,
        deliveryState: view.deliveryState,
        declaredDeliveryState: view.declaredDeliveryState,
        repositories: view.repositories,
        coverage: assignment.coverage,
        qualifiedAgents: assignment.qualifiedAgents,
        openGaps: view.knownGaps.length,
        issueCount: issues.issues.filter((i) => i.projectId === p.id).length,
      };
    }),
    issues: issues.issues,
  };
}

/** Organisation-level project overview for the Control Centre. */
function projectOverview({ registry = null } = {}) {
  const ctx = context();
  const reg = registry || ctx.routingRegistry;
  const projects = projectsOf(reg);
  const views = projects.map((p) => projectView(p, ctx));
  const byDeliveryState = {};
  for (const v of views) byDeliveryState[v.deliveryState] = (byDeliveryState[v.deliveryState] || 0) + 1;
  const byClassification = {};
  for (const v of views) byClassification[v.classification] = (byClassification[v.classification] || 0) + 1;
  const issues = detectIssues({ registry: reg });
  return {
    generatedAt: new Date().toISOString(),
    total: views.length,
    byDeliveryState,
    byClassification,
    verifiedRepositories: views.reduce((n, v) => n + v.repositories.filter((r) => r.confirmed).length, 0),
    unverifiedRepositories: views.reduce((n, v) => n + v.repositories.filter((r) => !r.confirmed).length, 0),
    issueCount: issues.issueCount,
    statusVocabulary: [...STATUS_VOCABULARY],
  };
}

module.exports = {
  setProjectIntelligenceData,
  ProjectIntelligenceError,
  STATUS_VOCABULARY,
  EVIDENCE_GATED_STATES,
  EVIDENCE_REQUIREMENTS,
  evidenceGatedState,
  listProjects,
  getProject,
  searchProjects,
  resolveRelations,
  detectIssues,
  projectAgentAssignments,
  routeProjectTask,
  projectHealthReport,
  projectOverview,
};
