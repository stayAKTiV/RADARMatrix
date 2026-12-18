'use strict';

/**
 * RADARMatrix Admin Status Data Layer
 *
 * Aggregates the REAL state of the agent ecosystem and integrations from the
 * canonical sources already in the repository:
 *
 *   - apps/agent-skills/agent-registry.json        (agents, memory policies)
 *   - apps/agent-skills/registry.json              (skill registry)
 *   - apps/agent-skills/skill-manifest.json        (skill integrity manifest)
 *   - apps/agent-skills/integration-catalogue.json (integration catalogue)
 *   - runtime/agent-ecosystem.cjs                  (validation, permissions)
 *   - runtime/skill-import.cjs                     (skill validation status)
 *   - runtime/integration-catalogue.cjs            (operational state)
 *
 * Honesty rules:
 *   - Every value is read from the canonical files; nothing is hardcoded.
 *   - An integration is reported operational ONLY when the catalogue runtime
 *     says so (adapter implemented + discovered + authorized-verified +
 *     connection AVAILABLE). Discovery is shown separately from authorization.
 *   - Pending approvals are derived from skill-import records supplied by the
 *     caller (the import workflow is stateless); when none are supplied the
 *     list is empty and says so.
 *   - No credential values are ever read or returned.
 */

const { readFileSync, existsSync } = require('node:fs');
const { resolve } = require('node:path');
const eco = require('./agent-ecosystem.cjs');
const catalogue = require('./integration-catalogue.cjs');
const skillImport = require('./skill-import.cjs');

const AGENT_SKILLS_ROOT = resolve(__dirname, '../../../agent-skills');
const MANIFEST_PATH = resolve(AGENT_SKILLS_ROOT, 'skill-manifest.json');

function loadManifest() {
  if (!existsSync(MANIFEST_PATH)) return null;
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
}

function skillStatuses({ skillRegistry = eco.loadSkillRegistry(), manifest = loadManifest() } = {}) {
  const manifestById = new Map(((manifest && manifest.skills) || []).map((s) => [s.id, s]));
  return (skillRegistry.skills || []).map((skill) => {
    const entry = manifestById.get(skill.id);
    let validationStatus = 'UNKNOWN';
    let integrity = null;
    if (entry) {
      validationStatus = 'VALIDATED';
      integrity = { algorithm: 'sha256', sha256: entry.sha256, bytes: entry.bytes };
    }
    return {
      id: skill.id,
      name: skill.name,
      file: skill.file,
      validationStatus,
      inManifest: Boolean(entry),
      integrity,
    };
  });
}

function agentStatuses({ registry = eco.loadAgentRegistry(), skillRegistry = eco.loadSkillRegistry() } = {}) {
  const skillIds = new Set((skillRegistry.skills || []).map((s) => s.id));
  return (registry.agents || []).map((agent) => {
    const errors = eco.validateAgent(agent, { skillIds });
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
      memoryPolicy: agent.memory_policy,
      permissions: {
        prepare: (agent.permissions?.prepare || []).slice(),
        execute: (agent.permissions?.execute || []).slice(),
      },
      validation: { valid: errors.length === 0, errors },
    };
  });
}

function integrationStatuses({ catalogueData = catalogue.loadCatalogue(), liveChecks = {} } = {}) {
  return (catalogueData.records || []).map((record) => {
    const liveCheck = liveChecks[record.id] || null;
    const report = catalogue.availabilityReport(record, liveCheck);
    return {
      id: record.id,
      provider: record.provider,
      category: record.category,
      discoveryState: record.discoveryState,
      adapterImplemented: record.adapterImplemented,
      authorizationState: record.authorizationState,
      connectionState: report.connectionState,
      operational: report.operational,
      reasons: report.reasons,
      supportedActions: (record.supportedActions || []).slice(),
      permissionScope: record.permissionScope,
      authEnvVars: (record.auth?.envVars || []).slice(),
    };
  });
}

/**
 * Pending approvals for skill activation/deactivation.
 * Derived from skill-import records (lifecycle DISCOVERED/VALIDATED/REGISTERED
 * awaiting an approver). The import workflow is stateless, so the caller
 * supplies the records; with none supplied the list is empty.
 */
function pendingApprovals({ importRecords = [] } = {}) {
  return (importRecords || [])
    .filter((r) => ['DISCOVERED', 'VALIDATED', 'REGISTERED'].includes(r.lifecycle))
    .map((r) => ({
      skillId: r.id,
      name: r.name || r.id,
      lifecycle: r.lifecycle,
      validationStatus: r.validationStatus,
      action: 'ACTIVATE',
      requiresApprover: true,
    }));
}

function buildAdminStatus({ registry = eco.loadAgentRegistry(), skillRegistry = eco.loadSkillRegistry(), manifest = loadManifest(), catalogueData = catalogue.loadCatalogue(), liveChecks = {}, importRecords = [] } = {}) {
  const agents = agentStatuses({ registry, skillRegistry });
  const skills = skillStatuses({ skillRegistry, manifest });
  const integrations = integrationStatuses({ catalogueData, liveChecks });
  const approvals = pendingApprovals({ importRecords });
  const statusCounts = {};
  for (const a of agents) statusCounts[a.status] = (statusCounts[a.status] || 0) + 1;
  return {
    generatedAt: new Date().toISOString(),
    agents,
    skills,
    integrations,
    pendingApprovals: approvals,
    summary: {
      agentCount: agents.length,
      agentStatusCounts: statusCounts,
      skillCount: skills.length,
      skillsValidated: skills.filter((s) => s.validationStatus === 'VALIDATED').length,
      integrationCount: integrations.length,
      integrationsOperational: integrations.filter((i) => i.operational).length,
      pendingApprovalCount: approvals.length,
    },
  };
}

module.exports = {
  loadManifest,
  skillStatuses,
  agentStatuses,
  integrationStatuses,
  pendingApprovals,
  buildAdminStatus,
};
