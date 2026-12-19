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

/**
 * Webhook Monitor: actual ingress state from the event inbox ledger. Safe
 * fields only — never payloads or secrets. Honest when no inbox is supplied.
 */
function webhookMonitor({ events = null } = {}) {
  if (!events) return { available: false, reason: 'NO_EVENT_INBOX_CONFIGURED' };
  const byStatus = {};
  const byProvider = {};
  const byVerification = {};
  for (const event of events) {
    byStatus[event.status] = (byStatus[event.status] || 0) + 1;
    byProvider[event.sourceProvider] = (byProvider[event.sourceProvider] || 0) + 1;
    byVerification[event.verificationStatus] = (byVerification[event.verificationStatus] || 0) + 1;
  }
  return {
    available: true,
    total: events.length,
    byStatus,
    byProvider,
    byVerificationStatus: byVerification,
    reviewQueue: events.filter((e) => e.status === 'REVIEW').map((e) => ({
      eventId: e.eventId, eventType: e.eventType, provider: e.sourceProvider,
      note: (e.statusHistory || []).at(-1)?.note || null,
    })),
    recent: events.slice(-20).map((e) => ({
      eventId: e.eventId, eventType: e.eventType, provider: e.sourceProvider,
      status: e.status, verificationStatus: e.verificationStatus, receivedAt: e.receivedAt,
    })),
  };
}

/** Agent Queue view: pending/running/retryable/approval/completed/failed/dead-lettered. */
function agentQueueView({ taskQueue = null, summary = null } = {}) {
  let data = summary;
  if (!data && taskQueue) {
    const result = taskQueue.summary();
    if (result && typeof result.then === 'function') {
      // Asynchronous (D1) queues must be preloaded by the caller — this data
      // layer is synchronous and never fabricates a summary.
      return { available: false, reason: 'ASYNC_TASK_QUEUE_REQUIRES_PRELOADED_SUMMARY', note: 'Await taskQueue.summary() and pass the result as summary.' };
    }
    data = result;
  }
  if (!data) return { available: false, reason: 'NO_TASK_QUEUE_CONFIGURED' };
  const byStatus = data.byStatus || {};
  return {
    available: true,
    total: data.total,
    pending: byStatus.QUEUED || 0,
    running: byStatus.RUNNING || 0,
    retryable: byStatus.RETRYABLE || 0,
    awaitingApproval: byStatus.APPROVAL_WAITING || 0,
    completed: byStatus.COMPLETED || 0,
    failed: byStatus.FAILED || 0,
    deadLettered: byStatus.DEAD_LETTER || 0,
    byStatus,
  };
}

/** Worker Monitor: actual agent/worker heartbeats and operational modes. */
function workerMonitor({ heartbeats = null, now = () => new Date() } = {}) {
  if (!heartbeats) return { available: false, reason: 'NO_HEARTBEAT_REGISTRY_CONFIGURED' };
  const byMode = {};
  const byHealth = {};
  const stale = [];
  for (const heartbeat of heartbeats) {
    byMode[heartbeat.operationalMode] = (byMode[heartbeat.operationalMode] || 0) + 1;
    byHealth[heartbeat.healthStatus] = (byHealth[heartbeat.healthStatus] || 0) + 1;
    const ageMs = now().getTime() - new Date(heartbeat.lastHeartbeatAt).getTime();
    if (ageMs > 10 * 60 * 1000) stale.push({ agentId: heartbeat.agentId, ageMs: Math.round(ageMs), mode: heartbeat.operationalMode });
  }
  return {
    available: true,
    total: heartbeats.length,
    byMode,
    byHealth,
    staleHeartbeats: stale,
    agents: heartbeats.map((h) => ({
      agentId: h.agentId, mode: h.operationalMode, health: h.healthStatus,
      currentTaskId: h.currentTaskId, queueBacklog: h.queueBacklog, failureCount: h.failureCount,
      lastHeartbeatAt: h.lastHeartbeatAt, lastSuccessfulTaskAt: h.lastSuccessfulTaskAt,
      lastModelInvocationAt: h.lastModelInvocationAt, integrations: h.integrations,
    })),
  };
}

/** Schedule Monitor: durable schedule definitions and next/last run state. */
function scheduleMonitor({ schedules = null } = {}) {
  if (!schedules) return { available: false, reason: 'NO_SCHEDULER_CONFIGURED' };
  return {
    available: true,
    total: schedules.length,
    enabled: schedules.filter((s) => s.enabled).length,
    schedules: schedules.map((s) => ({
      scheduleId: s.scheduleId, name: s.name, expression: s.expression,
      nextRunAt: s.nextRunAt, enabled: s.enabled, lastRunAt: s.lastRunAt, lastOutcome: s.lastOutcome,
    })),
  };
}

/** CI Monitor: workflow run state. Honest when no CI data is supplied. */
function ciMonitor({ runs = null } = {}) {
  if (!runs) return { available: false, reason: 'NO_CI_DATA_SOURCE_CONFIGURED', note: 'CI state requires an authorised GitHub data source; nothing is fabricated.' };
  return {
    available: true,
    total: runs.length,
    runs: runs.map((r) => ({
      repository: r.repository, branch: r.branch, commit: r.commit, workflow: r.workflow,
      status: r.status, conclusion: r.conclusion || null, runId: r.runId || null, url: r.url || null,
    })),
  };
}

/** System health view: threshold evaluation result with alerts. */
function systemHealthView({ health = null } = {}) {
  if (!health) return { available: false, reason: 'NO_SYSTEM_MONITOR_EVALUATION_SUPPLIED' };
  return {
    available: true,
    status: health.status,
    alerts: health.alerts || [],
    unknownMetrics: health.unknownMetrics || [],
    evaluatedAt: health.evaluatedAt || null,
  };
}

/**
 * Execution Architecture view (directive: Control Centre must reflect real
 * operational state). Aggregates the actual runtime state of the model
 * provider lifecycle, integration gateway, project bindings and model
 * invocation receipts. Every value is read from the live modules; nothing is
 * simulated. Missing inputs are reported as unavailable, never as healthy.
 */
function executionArchitectureView({
  providerLifecycle = null,
  integrationGateway = null,
  projectBinding = null,
  receipts = null,
} = {}) {
  const view = {
    available: true,
    providers: providerLifecycle
      ? { available: true, authorized: providerLifecycle.authorized === true, reason: providerLifecycle.reason || null, providers: providerLifecycle.providers || [] }
      : { available: false, reason: 'NO_PROVIDER_LIFECYCLE_SUPPLIED' },
    integrations: integrationGateway
      ? { available: true, summary: integrationGateway.summary() }
      : { available: false, reason: 'NO_INTEGRATION_GATEWAY_SUPPLIED' },
    projects: projectBinding
      ? { available: true, summary: projectBinding.summary() }
      : { available: false, reason: 'NO_PROJECT_BINDING_SUPPLIED' },
    modelReceipts: receipts
      ? {
          available: true,
          total: receipts.length,
          invoked: receipts.filter((r) => r.invoked === true).length,
          failed: receipts.filter((r) => r.invoked !== true).length,
          lastAt: receipts.length > 0 ? receipts[receipts.length - 1].at : null,
        }
      : { available: false, reason: 'NO_RECEIPT_LOG_SUPPLIED' },
  };
  return view;
}

/**
 * Workforce view (directive: Phase F): capability and responsibility map
 * derived from the real agent registry, department catalogue and workforce
 * map. Missing input is reported unavailable, never healthy.
 */
function workforceView({ capabilityMap = null, health = null } = {}) {
  if (!capabilityMap) return { available: false, reason: 'NO_WORKFORCE_MAP_SUPPLIED' };
  const all = capabilityMap.flatMap((d) => d.agents || []);
  const seen = new Set();
  const agents = all.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
  const byState = {};
  for (const agent of agents) byState[agent.status] = (byState[agent.status] || 0) + 1;
  return {
    available: true,
    departments: capabilityMap.length,
    agents: agents.length,
    byState,
    unresolvedSkills: agents.flatMap((a) => (a.skills || []).filter((s) => !s.resolved).map((s) => `${a.id}:${s.id}`)),
    health: health || null,
  };
}

/**
 * Continuous operations view (directive: Phase G): latest health-check run,
 * open incidents and founder control state. Missing input is unavailable.
 */
function continuousOpsView({ latestRun = null, incidents = null, processingPaused = null } = {}) {
  if (!latestRun && !incidents) return { available: false, reason: 'NO_CONTINUOUS_OPS_DATA_SUPPLIED' };
  return {
    available: true,
    latestRun: latestRun || null,
    openIncidents: Array.isArray(incidents) ? incidents.filter((i) => i.status !== 'RESOLVED') : null,
    incidentCount: Array.isArray(incidents) ? incidents.length : null,
    processingPaused,
  };
}

/** Founder Controls view: current control state (read-only, safe during stop). */
function founderControlsView({ controls = null } = {}) {
  if (!controls) return { available: false, reason: 'NO_FOUNDER_CONTROLS_CONFIGURED' };
  return { available: true, controls };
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
  webhookMonitor,
  agentQueueView,
  workerMonitor,
  scheduleMonitor,
  ciMonitor,
  systemHealthView,
  executionArchitectureView,
  workforceView,
  continuousOpsView,
  founderControlsView,
};
