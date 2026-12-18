'use strict';

/**
 * RADARMatrix Control Centre — data layer (RADARMatrix 2, Phase 2)
 *
 * Read-only aggregation of ACTUAL system state for the founder's control
 * centre. Every value is read from canonical sources; nothing is fabricated.
 *
 * Design rules (deliberate, do not relax):
 *   1. READ-ONLY. This module never mutates registries, queues, connectors or
 *      permissions. Administrative write operations require the
 *      authentication/authorization layer and are not implemented here.
 *   2. HONEST STATES. A connector is never reported connected without a real
 *      successful connection check; a task queue that is not configured is
 *      reported as unavailable, never as empty-or-healthy by assumption.
 *   3. NO CREDENTIALS. No credential values are ever read or returned.
 */

const eco = require('./agent-ecosystem.cjs');
const catalogue = require('./integration-catalogue.cjs');
const adminStatus = require('./admin-status.cjs');

const EXTENSION_LIFECYCLE = ['DISCOVERED', 'REVIEWED', 'INSTALLED', 'CONFIGURED', 'ENABLED', 'DISABLED', 'REMOVED'];

/** Extension catalogue. Entries are honest about their actual state. */
const EXTENSIONS = [
  {
    id: 'radarmatrix-browser',
    name: 'RADARMatrix Everywhere (browser extension)',
    kind: 'browser_extension',
    origin: 'official',
    lifecycle: 'DISCOVERED',
    note: 'Planned WebExtensions client for Chrome, Edge, Firefox and Safari. Not built, packaged or installed.',
  },
  {
    id: 'radar-laboratory',
    name: 'RADAR Laboratory (self-repository work loop)',
    kind: 'internal_tool',
    origin: 'internal',
    lifecycle: 'INSTALLED',
    note: 'Existing laboratory: git worktree isolation, hash-chained task ledger and approval gate. Propose-only by default.',
  },
  {
    id: 'radar-agent-loop',
    name: 'RADAR Agent Loop runtime',
    kind: 'internal_tool',
    origin: 'internal',
    lifecycle: 'INSTALLED',
    note: 'Phase 1 foundation: durable task queue, scheduler and worker runtime. File-backed queue; D1 adapter planned.',
  },
];

function organisationOverview({
  registry = eco.loadAgentRegistry(),
  skillRegistry = eco.loadSkillRegistry(),
  catalogueData = catalogue.loadCatalogue(),
  taskQueue = null,
} = {}) {
  const agents = registry.agents || [];
  const agentStatusCounts = {};
  for (const agent of agents) agentStatusCounts[agent.status] = (agentStatusCounts[agent.status] || 0) + 1;

  const integrations = catalogueData.records || [];
  const integrationsOperational = integrations.filter((r) => catalogue.isOperational(r)).length;

  const projects = skillRegistry.projects || [];
  const departments = skillRegistry.departments || [];
  const tasks = taskQueue ? taskQueue.summary() : null;

  return {
    generatedAt: new Date().toISOString(),
    organisation: {
      name: 'Royal Empire Management',
      brand: 'RADARCharts by REM',
      system: 'RADARMatrix 2',
    },
    agents: {
      total: agents.length,
      byStatus: agentStatusCounts,
      active: (agentStatusCounts.ACTIVE || 0),
      ready: (agentStatusCounts.CONFIGURED || 0) + (agentStatusCounts.VERIFIED || 0) + (agentStatusCounts.PARTIALLY_VERIFIED || 0),
      planned: (agentStatusCounts.PROPOSED || 0) + (agentStatusCounts.DOCUMENTED || 0),
    },
    departments: { total: departments.length, catalogued: departments.filter((d) => d.status === 'CATALOGUED').length },
    projects: { total: projects.length, registered: projects.filter((p) => p.status === 'REGISTERED').length },
    skills: { total: (skillRegistry.skills || []).length },
    integrations: { total: integrations.length, operational: integrationsOperational },
    tasks: tasks
      ? { configured: true, ...tasks }
      : { configured: false, reason: 'NO_TASK_QUEUE_CONFIGURED' },
    registryVersion: skillRegistry.registryVersion || null,
  };
}

/**
 * Task observatory: real task queue contents grouped by status. When no queue
 * is supplied the observatory honestly reports unavailable.
 */
function taskObservatory({ taskQueue = null } = {}) {
  if (!taskQueue) {
    return { available: false, reason: 'NO_TASK_QUEUE_CONFIGURED', tasks: [], deadLetters: [], summary: null };
  }
  const tasks = taskQueue.list();
  const byStatus = {};
  for (const task of tasks) (byStatus[task.status] = byStatus[task.status] || []).push(task);
  return {
    available: true,
    summary: taskQueue.summary(),
    tasks: tasks.map((t) => ({
      id: t.id,
      kind: t.kind,
      status: t.status,
      priority: t.priority,
      projectId: t.projectId,
      agentId: t.agentId,
      attempts: t.attempts,
      maxAttempts: t.maxAttempts,
      nextRetryAt: t.nextRetryAt,
      lease: t.lease,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })),
    byStatus: Object.fromEntries(Object.entries(byStatus).map(([status, list]) => [status, list.length])),
    deadLetters: taskQueue.deadLetters().map((t) => ({ id: t.id, kind: t.kind, lastError: t.lastError || null })),
    awaitingApproval: (byStatus.APPROVAL_WAITING || []).map((t) => ({ id: t.id, kind: t.kind, resultRecorded: Boolean(t.result) })),
  };
}

/** Extension registry with controlled lifecycle; no extension is executed here. */
function extensionRegistry({ extensions = EXTENSIONS } = {}) {
  return {
    lifecycle: EXTENSION_LIFECYCLE,
    total: extensions.length,
    extensions: extensions.map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      origin: e.origin,
      lifecycle: e.lifecycle,
      note: e.note,
      executable: false,
    })),
  };
}

/**
 * MCP tool discovery: tools actually declared by registered agents and the
 * integration catalogue. Discovery only — no tool is invoked.
 */
function mcpToolDiscovery({ registry = eco.loadAgentRegistry(), catalogueData = catalogue.loadCatalogue() } = {}) {
  const tools = new Map();
  for (const agent of registry.agents || []) {
    for (const tool of (agent.permissions && agent.permissions.allowedMcpTools) || agent.tools || []) {
      if (!tools.has(tool)) tools.set(tool, { tool, declaredBy: [] });
      tools.get(tool).declaredBy.push(agent.id);
    }
  }
  const mcpRecord = (catalogueData.records || []).find((r) => r.id === 'radar_mcp_tools');
  return {
    tools: [...tools.values()],
    total: tools.size,
    gatewayRecord: mcpRecord ? {
      id: mcpRecord.id,
      discoveryState: mcpRecord.discoveryState,
      adapterImplemented: mcpRecord.adapterImplemented,
      authorizationState: mcpRecord.authorizationState,
      note: 'Tool discovery reflects declarations only; no MCP transport is connected by this view.',
    } : null,
  };
}

/** Permission review: per-agent prepare/execute profiles and MCP grants. */
function permissionReview({ registry = eco.loadAgentRegistry() } = {}) {
  return (registry.agents || []).map((agent) => ({
    agentId: agent.id,
    status: agent.status,
    permissions: {
      prepare: (agent.permissions && agent.permissions.prepare) || [],
      execute: (agent.permissions && agent.permissions.execute) || [],
      allowedMcpTools: (agent.permissions && agent.permissions.allowedMcpTools) || [],
    },
    executeRequiresAuthorization: true,
    note: 'Execute actions require explicit human authorization through the agent ecosystem gate.',
  }));
}

/**
 * Department operations: each department's lead (assigned only from a
 * matching registered agent domain), its capabilities, and its real work
 * queue from the task queue. Departments without a matching agent honestly
 * report no lead.
 */
function departmentOperations({ taskQueue = null, skillRegistry = eco.loadSkillRegistry(), agentRegistry = eco.loadAgentRegistry() } = {}) {
  const agentsById = new Map((agentRegistry.agents || []).map((a) => [a.id, a]));
  const tasks = taskQueue ? taskQueue.list() : [];
  return (skillRegistry.departments || []).map((dept) => {
    const lead = dept.leadAgentId ? agentsById.get(dept.leadAgentId) || null : null;
    const departmentTasks = tasks.filter((t) => t.departmentId === dept.id);
    const byStatus = {};
    for (const task of departmentTasks) byStatus[task.status] = (byStatus[task.status] || 0) + 1;
    return {
      id: dept.id,
      letter: dept.letter,
      name: dept.name,
      status: dept.status,
      leadAgentId: dept.leadAgentId || null,
      lead: lead ? { id: lead.id, name: lead.name, status: lead.status } : null,
      leadReason: dept.leadReason || null,
      capabilities: (dept.capabilities || []).length,
      tasks: { total: departmentTasks.length, byStatus },
    };
  });
}

/** Connector management view: honest discovery vs authorization vs connection. */
function connectorManagement({ catalogueData = catalogue.loadCatalogue(), liveChecks = {} } = {}) {
  return adminStatus.integrationStatuses({ catalogueData, liveChecks }).map((record) => ({
    id: record.id,
    category: record.category,
    discoveryState: record.discoveryState,
    adapterImplemented: record.adapterImplemented,
    authorizationState: record.authorizationState,
    connectionState: record.connectionState,
    operational: record.operational,
    reasons: record.reasons,
    note: 'A connector is operational only after adapter implementation, authorization and a successful live connection check.',
  }));
}

module.exports = {
  EXTENSION_LIFECYCLE,
  EXTENSIONS,
  organisationOverview,
  taskObservatory,
  extensionRegistry,
  mcpToolDiscovery,
  permissionReview,
  departmentOperations,
  connectorManagement,
};
