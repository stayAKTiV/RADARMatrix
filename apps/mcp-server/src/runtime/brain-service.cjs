'use strict';

const { createMemoryStore } = require('./memory-store.cjs');
const routing = require('./agent-routing.cjs');
const ecosystem = require('./agent-ecosystem.cjs');
const integrationCatalogue = require('./integration-catalogue.cjs');

const BRAIN_AGENT_ID = 'radar_master_intelligence';
const SCHEMA_VERSION = '1.0';

class BrainServiceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'BrainServiceError';
    this.code = code;
    this.status = status;
  }
}

function requiredString(value, field, maxLength = 4000) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BrainServiceError('INVALID_INPUT', `${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new BrainServiceError('INVALID_INPUT', `${field} exceeds ${maxLength} characters`);
  }
  return trimmed;
}

function workspaceId(value) {
  return requiredString(value, 'workspace_id', 200);
}

function optionalId(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return requiredString(value, field, 200);
}

function page(items, limit, offset) {
  const take = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
  const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  return { items: items.slice(start, start + take), total: items.length, limit: take, offset: start };
}

function scoreText(content, query) {
  const haystack = String(content || '').toLowerCase();
  const needle = query.toLowerCase();
  if (!needle) return 0;
  let score = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    score += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return score;
}

function createBrainService({
  queue = null,
  memoryStoreFactory = null,
  knowledgeDocuments = [],
  projectProvider = null,
  integrationProvider = null,
  modelRouter = null,
  providerRegistry = null,
  executionManifest = null,
  channelRegistry = null,
  execute = null,
  now = () => new Date(),
  runtimeMode = process.env.RADARMATRIX_RUNTIME_MODE || 'fail_closed',
} = {}) {
  const stores = new Map();

  function storeFor(workspace) {
    const id = workspaceId(workspace);
    if (stores.has(id)) return stores.get(id);
    let store = null;
    if (memoryStoreFactory) store = memoryStoreFactory(id);
    if (!store && (runtimeMode === 'development' || runtimeMode === 'test')) store = createMemoryStore();
    stores.set(id, store);
    return store;
  }

  function recordsFor(workspace) {
    const store = storeFor(workspace);
    if (!store) return [];
    try {
      return store.read(BRAIN_AGENT_ID, { scope: 'organization' }).records || [];
    } catch {
      return [];
    }
  }

  function requireStore(workspace) {
    const store = storeFor(workspace);
    if (!store) {
      throw new BrainServiceError('MEMORY_UNAVAILABLE', 'A workspace-scoped durable memory backend is required', 503);
    }
    return store;
  }

  function documentsFor(workspace) {
    const id = workspaceId(workspace);
    const documents = typeof knowledgeDocuments === 'function' ? knowledgeDocuments(id) : knowledgeDocuments;
    if (!Array.isArray(documents)) return [];
    return documents.filter((document) => !document.workspaceId || document.workspaceId === id);
  }

  function writeMemory(workspace, content, tags, source) {
    const id = workspaceId(workspace);
    const record = requireStore(id).write(BRAIN_AGENT_ID, {
      scope: 'organization',
      content,
      provenance: 'UNVERIFIED',
      source: source || 'brain-service',
      tags: Array.isArray(tags) ? tags : [],
    });
    return {
      memory_id: record.id,
      recorded_at: record.createdAt,
      immutable: true,
      workspace_id: id,
      scope: record.scope,
    };
  }

  function search(workspace, query, { limit = 10, offset = 0, memoryOnly = false, projectId = null } = {}) {
    const id = workspaceId(workspace);
    const needle = requiredString(query, 'query', 500);
    const results = [];
    if (!memoryOnly) {
      for (const document of documentsFor(id)) {
        const relevance = scoreText(`${document.summary || ''} ${document.content || ''}`, needle);
        if (relevance === 0) continue;
        results.push({
          id: String(document.id || 'repository-document'),
          title: String(document.summary || document.id || 'Repository document'),
          excerpt: String(document.content || '').slice(0, 500),
          relevance_score: relevance,
          source: 'repository',
          workspace_id: id,
        });
      }
    }
    for (const record of recordsFor(id)) {
      if (projectId && record.projectId !== projectId) continue;
      const relevance = scoreText(`${record.content} ${(record.tags || []).join(' ')}`, needle);
      if (relevance === 0) continue;
      results.push({
        id: record.id,
        title: `Memory ${record.id}`,
        excerpt: String(record.content || '').slice(0, 500),
        relevance_score: relevance,
        source: 'memory',
        workspace_id: id,
        provenance: record.provenance,
      });
    }
    results.sort((left, right) => right.relevance_score - left.relevance_score || left.id.localeCompare(right.id));
    const resultPage = page(results, limit, offset);
    return { results: resultPage.items, total: resultPage.total, limit: resultPage.limit, offset: resultPage.offset, workspace_id: id, query: needle };
  }

  function recall(workspace, { decisionId = null, limit = 20 } = {}) {
    const id = workspaceId(workspace);
    const records = recordsFor(id);
    const decisions = records
      .filter((record) => (record.tags || []).includes('decision'))
      .filter((record) => !decisionId || record.id === decisionId)
      .slice(0, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20)
      .map((record) => {
        let body = {};
        try { body = JSON.parse(record.content); } catch { body = { decision: record.content }; }
        return {
          decision_id: record.id,
          recorded_by: record.ownerAgentId,
          recorded_at: record.createdAt,
          decision: body.decision || null,
          rationale: body.rationale || null,
          status: 'active',
          immutable: true,
          workspace_id: id,
        };
      });
    return {
      decisions,
      memories: records.slice(0, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20),
      workspace_id: id,
    };
  }

  function remember(workspace, content) {
    const id = workspaceId(workspace);
    return writeMemory(id, requiredString(content, 'content'), ['memory'], 'mcp:radar.remember');
  }

  function recordDecision(workspace, decision, rationale) {
    const id = workspaceId(workspace);
    const body = JSON.stringify({
      decision: requiredString(decision, 'decision'),
      rationale: requiredString(rationale, 'rationale'),
    });
    return writeMemory(id, body, ['decision'], 'mcp:radar.record_decision');
  }

  function listProjects(workspace) {
    const id = workspaceId(workspace);
    if (projectProvider && typeof projectProvider.list === 'function') {
      return projectProvider.list(id).map((project) => ({ ...project, workspace_id: id }));
    }
    const projects = ecosystem.loadSkillRegistry().projects || [];
    return projects
      .filter((project) => project.workspaceId === id || project.workspace_id === id)
      .map((project) => ({ ...project, workspace_id: id }));
  }

  function getProject(workspace, projectId) {
    const id = workspaceId(workspace);
    const wanted = requiredString(projectId, 'project_id', 200);
    const project = listProjects(id).find((candidate) => candidate.id === wanted);
    if (!project) throw new BrainServiceError('PROJECT_NOT_FOUND', `Project not found: ${wanted}`, 404);
    return project;
  }

  function getEntity(workspace, projectId, entityId) {
    const project = getProject(workspace, projectId);
    const wanted = requiredString(entityId, 'entity_id', 200);
    const entities = Array.isArray(project.entities) ? project.entities : [];
    const entity = entities.find((candidate) => candidate.id === wanted);
    if (!entity) throw new BrainServiceError('ENTITY_NOT_FOUND', `Entity not found: ${wanted}`, 404);
    return { ...entity, workspace_id: workspaceId(workspace), project_id: project.id };
  }

  function listAgents(workspace, category = 'auto') {
    const id = workspaceId(workspace);
    return { ...routing.getAgentDirectory(category), workspace_id: id };
  }

  function getAgent(workspace, agentId) {
    const id = workspaceId(workspace);
    const wanted = requiredString(agentId, 'agent_id', 200);
    const agent = routing.getAgentDirectory().agents.find((candidate) => candidate.id === wanted);
    if (!agent) throw new BrainServiceError('AGENT_NOT_FOUND', `Agent not found: ${wanted}`, 404);
    return { ...agent, workspace_id: id };
  }

  function planTask(workspace, goal, category = 'auto') {
    const id = workspaceId(workspace);
    return { ...routing.planTask(requiredString(goal, 'goal'), category), workspace_id: id };
  }

  function assertQueue() {
    if (!queue) throw new BrainServiceError('EXECUTION_UNAVAILABLE', 'A durable task queue is required', 503);
  }

  function taskInWorkspace(task, workspace) {
    const id = workspaceId(workspace);
    if (!task || task.envelope?.workspaceId !== id) {
      throw new BrainServiceError('TASK_NOT_FOUND', 'Task not found in this workspace', 404);
    }
    return task;
  }

  function dispatchTask(workspace, input) {
    const id = workspaceId(workspace);
    assertQueue();
    const goal = requiredString(input.goal || input.request, 'goal');
    const plan = routing.planTask(goal, input.category || 'auto');
    const assignment = plan.assignments?.[0];
    const agentId = optionalId(input.agentId || input.agent_id, 'agent_id') || assignment?.agent?.id;
    if (!agentId) throw new BrainServiceError('NO_ROUTE', 'No specialist agent matched this request', 422);
    const { detectConsequential } = require('./master-intelligence.cjs');
    const consequential = detectConsequential(goal);
    const idempotencyKey = optionalId(input.idempotencyKey || input.idempotency_key, 'idempotency_key');
    const task = queue.enqueue({
      kind: 'agent.execute',
      agentId,
      input: { request: goal, domain: plan.selectedCategory || 'general', routingRationale: assignment?.rationale || null },
      priority: input.priority || 'P2',
      projectId: optionalId(input.projectId || input.project_id, 'project_id'),
      workspaceId: id,
      actorId: optionalId(input.actorId || input.actor_id, 'actor_id'),
      contextRefs: Array.isArray(input.contextRefs) ? input.contextRefs.slice(0, 32).map(String) : [],
      permissions: Array.isArray(input.permissions) ? input.permissions.slice(0, 64).map(String) : [],
      requiresApproval: consequential.length > 0,
      approvalState: consequential.length > 0 ? 'PENDING' : 'NOT_REQUIRED',
      idempotencyKey,
      correlationId: optionalId(input.correlationId || input.correlation_id, 'correlation_id'),
    });
    return {
      task_id: task.id,
      status: task.status,
      contract_state: task.contractState,
      agent_id: task.agentId,
      requires_approval: task.requiresApproval === true,
      executed: false,
      idempotent_replay: task.idempotentReplay === true,
      workspace_id: id,
    };
  }

  function getTask(workspace, taskId) {
    assertQueue();
    const task = taskInWorkspace(queue.get(requiredString(taskId, 'task_id', 200)), workspace);
    return { ...task, workspace_id: workspaceId(workspace) };
  }

  function listTasks(workspace) {
    const id = workspaceId(workspace);
    assertQueue();
    return queue.list().filter((task) => task.envelope?.workspaceId === id);
  }

  function cancelTask(workspace, taskId, reason = null) {
    const task = getTask(workspace, taskId);
    const cancelled = queue.cancel(task.id, { reason: reason || 'cancelled by authenticated principal' });
    return { ...cancelled, workspace_id: workspaceId(workspace) };
  }

  function listApprovals(workspace) {
    const id = workspaceId(workspace);
    assertQueue();
    return queue.list({ status: 'APPROVAL_WAITING' })
      .filter((task) => task.envelope?.workspaceId === id)
      .map((task) => ({
        approval_id: task.id,
        task_id: task.id,
        agent_id: task.agentId,
        status: task.status,
        reason: task.lastTransitionReason || null,
        created_at: task.createdAt,
        workspace_id: id,
      }));
  }

  function getApproval(workspace, approvalId) {
    const task = getTask(workspace, approvalId);
    if (task.status !== 'APPROVAL_WAITING' && !task.approval) {
      throw new BrainServiceError('APPROVAL_NOT_FOUND', 'Approval not found', 404);
    }
    return {
      approval_id: task.id,
      task_id: task.id,
      status: task.status,
      approval: task.approval || null,
      result: task.result || null,
      workspace_id: workspaceId(workspace),
    };
  }

  function requestApproval(workspace, taskId, reason = null) {
    const task = getTask(workspace, taskId);
    if (task.requiresApproval !== true && task.status !== 'APPROVAL_WAITING') {
      throw new BrainServiceError('APPROVAL_NOT_REQUIRED', 'Task does not require approval', 409);
    }
    const updated = task.status === 'APPROVAL_WAITING'
      ? task
      : queue.requestApproval(task.id, { reason: reason || 'Founder approval required' });
    return { ...updated, workspace_id: workspaceId(workspace) };
  }

  function listIntegrations(workspace) {
    const id = workspaceId(workspace);
    if (integrationProvider && typeof integrationProvider.list === 'function') {
      return integrationProvider.list(id);
    }
    return integrationCatalogue.loadCatalogue().records
      .filter((record) => !record.workspaceId || record.workspaceId === id)
      .map((record) => ({
        id: record.id,
        provider: record.provider,
        category: record.category,
        discoveryState: record.discoveryState,
        adapterImplemented: record.adapterImplemented === true,
        authorizationState: record.authorizationState,
        connectionState: record.connectionState || 'UNKNOWN',
        supportedActions: record.supportedActions || [],
        permissionScope: record.permissionScope || null,
        workspace_id: id,
      }));
  }

  function checkIntegration(workspace, integrationId) {
    const id = workspaceId(workspace);
    const wanted = requiredString(integrationId, 'integration_id', 200);
    if (integrationProvider && typeof integrationProvider.check === 'function') {
      return integrationProvider.check(id, wanted);
    }
    const record = listIntegrations(id).find((candidate) => candidate.id === wanted);
    if (!record) throw new BrainServiceError('INTEGRATION_NOT_FOUND', `Integration not found: ${wanted}`, 404);
    return {
      integration_id: wanted,
      available: false,
      status: 'UNKNOWN',
      reason: 'LIVE_CHECK_NOT_CONFIGURED',
      workspace_id: id,
    };
  }

  function listChannelCapabilities(workspace) {
    const id = workspaceId(workspace);
    if (channelRegistry && typeof channelRegistry.list === 'function') return channelRegistry.list(id);
    return [];
  }

  function listProviders(workspace) {
    const id = workspaceId(workspace);
    if (providerRegistry) return providerRegistry.list().map((provider) => ({ ...provider, workspace_id: id }));
    if (modelRouter && typeof modelRouter.configuredProviders === 'function') {
      return modelRouter.configuredProviders().map((provider) => ({ ...provider, workspace_id: id }));
    }
    return [];
  }

  async function checkProvider(workspace, providerId, modelId = null) {
    const id = workspaceId(workspace);
    const wanted = requiredString(providerId, 'provider_id', 200);
    if (providerRegistry) return providerRegistry.check(wanted, modelId);
    return { providerId: wanted, modelId, available: false, status: 'UNKNOWN', reason: 'PROVIDER_REGISTRY_NOT_CONFIGURED', workspace_id: id };
  }

  function listExecutionManifest(workspace) {
    const id = workspaceId(workspace);
    if (!executionManifest) return [];
    return executionManifest.list().map((record) => ({ ...record, workspace_id: id }));
  }

  function brainStatus(workspace) {
    const id = workspaceId(workspace);
    const store = storeFor(id);
    let queueSummary = { available: false, reason: 'QUEUE_NOT_CONFIGURED' };
    if (queue) {
      try { queueSummary = { available: true, ...queue.summary() }; } catch { queueSummary = { available: false, reason: 'QUEUE_UNAVAILABLE' }; }
    }
    return {
      schema_version: SCHEMA_VERSION,
      workspace_id: id,
      status: 'OPERATIONAL',
      memory: { available: Boolean(store), durable: store?.durable === true, records: store ? recordsFor(id).length : 0 },
      queue: queueSummary,
      providers: providerRegistry
        ? providerRegistry.summary()
        : modelRouter && typeof modelRouter.summary === 'function' ? modelRouter.summary() : { available: false, reason: 'ROUTER_NOT_CONFIGURED' },
      executionManifest: executionManifest ? { available: true, agents: listExecutionManifest(id).length } : { available: false, reason: 'MANIFEST_NOT_CONFIGURED' },
      channels: channelRegistry ? { available: true, items: channelRegistry.list() } : { available: false, reason: 'CHANNEL_REGISTRY_NOT_CONFIGURED' },
      agents: { available: true, executionMode: 'plan_only' },
      execution: { sharedService: true, chatExecutor: execute ? 'configured' : 'not_configured' },
      at: now().toISOString(),
    };
  }

  function getContext(workspace) {
    const id = workspaceId(workspace);
    return {
      workspace_id: id,
      config: {
        default_role: 'viewer',
        features: {
          memory: Boolean(storeFor(id)),
          execution: Boolean(queue),
          chat: Boolean(execute),
        },
      },
      entities: documentsFor(id).map((document) => ({ id: document.id, summary: document.summary || null })),
      projects: listProjects(id),
    };
  }

  async function chat(input) {
    if (!execute) throw new BrainServiceError('NOT_IMPLEMENTED', 'Chat execution is not configured', 501);
    const body = typeof input === 'string' ? { message: input } : input || {};
    const id = workspaceId(body.workspace_id || body.workspaceId);
    const message = requiredString(body.message || body.content?.text || body.text, 'message');
    const record = await execute(message, {
      workspaceId: id,
      projectId: optionalId(body.project_id || body.projectId, 'project_id'),
      priority: body.priority || 'P2',
      idempotencyKey: optionalId(body.idempotency_key || body.idempotencyKey, 'idempotency_key'),
      context: {
        history: Array.isArray(body.history) ? body.history.slice(-8) : [],
        channel: body.channel || null,
        messageId: optionalId(body.message_id || body.messageId, 'message_id'),
        conversationId: optionalId(body.conversation_id || body.conversationId, 'conversation_id'),
        requestId: optionalId(body.request_id || body.requestId, 'request_id'),
        principalId: optionalId(body.principal_id || body.principalId, 'principal_id'),
      },
    });
    const results = Array.isArray(record.results) ? record.results : [];
    const completed = results.find((result) => result.status === 'COMPLETED' && result.output?.output?.content);
    if (completed) {
      const output = completed.output.output;
      return {
        status: 'COMPLETED',
        reply: output.content,
        providerId: output.providerId || null,
        model: output.model || null,
        latencyMs: output.latencyMs || null,
        fellBack: output.fellBack === true,
        attempts: output.attempts || [],
        execution: record,
      };
    }
    if (record.status === 'AWAITING_APPROVAL') {
      return { status: 'AWAITING_APPROVAL', reply: null, approval_required: true, execution: record };
    }
    return {
      status: record.status || 'INCOMPLETE',
      reply: null,
      error: record.error || { code: 'EXECUTION_INCOMPLETE', message: 'No verified model response was produced' },
      execution: record,
    };
  }

  function handleTool(tool, params = {}, context = {}) {
    const workspace = workspaceId(params.workspace_id || context.workspace_id);
    if (params.workspace_id && context.workspace_id && params.workspace_id !== context.workspace_id) {
      throw new BrainServiceError('WORKSPACE_FORBIDDEN', 'Requested workspace does not match the authenticated workspace', 403);
    }
    switch (tool) {
      case 'radar.brain_status': return brainStatus(workspace);
      case 'radar.get_context': return getContext(workspace);
      case 'radar.search': return search(workspace, params.query, params);
      case 'radar.memory_search': return search(workspace, params.query, { ...params, memoryOnly: true });
      case 'radar.recall': return recall(workspace, { decisionId: params.decision_id, limit: params.limit });
      case 'radar.get_project': return getProject(workspace, params.project_id);
      case 'radar.list_projects': return { projects: listProjects(workspace), workspace_id: workspace };
      case 'radar.search_project': return search(workspace, params.query, { ...params, projectId: params.project_id });
      case 'radar.get_entity': return getEntity(workspace, params.project_id, params.entity_id);
      case 'radar.list_agents': return listAgents(workspace, params.category);
      case 'radar.get_agent': return getAgent(workspace, params.agent_id);
      case 'radar.plan_task': return planTask(workspace, params.goal, params.category);
      case 'radar.dispatch_task': {
        const actorId = typeof context.caller_id === 'string' ? context.caller_id.trim() : '';
        if (!actorId) throw new BrainServiceError('AUTHENTICATED_PRINCIPAL_REQUIRED', 'An authenticated principal is required to dispatch a task', 401);
        return dispatchTask(workspace, { ...params, actorId, permissions: [] });
      }
      case 'radar.get_task': return getTask(workspace, params.task_id);
      case 'radar.cancel_task': return cancelTask(workspace, params.task_id, params.reason);
      case 'radar.remember': return remember(workspace, params.content);
      case 'radar.record_decision': return recordDecision(workspace, params.decision, params.rationale);
      case 'radar.list_approvals': return { approvals: listApprovals(workspace), workspace_id: workspace };
      case 'radar.get_approval': return getApproval(workspace, params.approval_id || params.task_id);
      case 'radar.request_approval': return requestApproval(workspace, params.task_id, params.reason);
      case 'radar.list_integrations': return { integrations: listIntegrations(workspace), workspace_id: workspace };
      case 'radar.check_integration': return checkIntegration(workspace, params.integration_id);
      case 'radar.list_channel_capabilities': return { capabilities: listChannelCapabilities(workspace), workspace_id: workspace };
      case 'radar.browser_automation': return {
        status: 'approval_required',
        action: params.action,
        approval_required: true,
        executed: false,
        reason: 'Browser automation requires the founder-approved workstation adapter.',
        workspace_id: workspace,
      };
      default: throw new BrainServiceError('UNKNOWN_TOOL', `Unknown tool: ${tool}`, 404);
    }
  }

  return {
    brainStatus,
    getContext,
    search,
    recall,
    remember,
    recordDecision,
    listProjects,
    getProject,
    getEntity,
    listAgents,
    getAgent,
    planTask,
    dispatchTask,
    getTask,
    listTasks,
    cancelTask,
    listApprovals,
    getApproval,
    requestApproval,
    listIntegrations,
    checkIntegration,
    listChannelCapabilities,
    listProviders,
    checkProvider,
    listExecutionManifest,
    chat,
    handleTool,
  };
}

module.exports = {
  BRAIN_AGENT_ID,
  SCHEMA_VERSION,
  BrainServiceError,
  createBrainService,
};
