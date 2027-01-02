import { randomUUID } from 'node:crypto';
import { TOOL_REGISTRY, canRoleExecuteTool } from '../mcp-server/src/chatgpt-app-contract.ts';

const ROUTE_POLICIES = [
  { pattern: /^\/api\/v1\/brain\/status$/, methods: ['GET'], tool: 'radar.brain_status' },
  { pattern: /^\/api\/v1\/chat$/, methods: ['POST'], capability: 'radar.chat', roleTool: 'radar.get_context' },
  { pattern: /^\/api\/v1\/conversations$/, methods: ['GET', 'POST'], capability: 'radar.chat', roleTool: 'radar.get_context' },
  { pattern: /^\/api\/v1\/conversations\/[^/]+$/, methods: ['GET'], capability: 'radar.chat', roleTool: 'radar.get_context' },
  { pattern: /^\/api\/v1\/tasks$/, methods: ['GET'], tool: 'radar.get_task' },
  { pattern: /^\/api\/v1\/tasks$/, methods: ['POST'], tool: 'radar.dispatch_task' },
  { pattern: /^\/api\/v1\/tasks\/[^/]+$/, methods: ['GET'], tool: 'radar.get_task' },
  { pattern: /^\/api\/v1\/tasks\/[^/]+\/cancel$/, methods: ['POST'], tool: 'radar.cancel_task' },
  { pattern: /^\/api\/v1\/agents$/, methods: ['GET'], tool: 'radar.list_agents' },
  { pattern: /^\/api\/v1\/agents\/[^/]+$/, methods: ['GET'], tool: 'radar.get_agent' },
  { pattern: /^\/api\/v1\/memory\/search$/, methods: ['GET', 'POST'], tool: 'radar.memory_search' },
  { pattern: /^\/api\/v1\/memory\/records$/, methods: ['GET'], tool: 'radar.recall' },
  { pattern: /^\/api\/v1\/memory\/records$/, methods: ['POST'], tool: 'radar.remember' },
  { pattern: /^\/api\/v1\/projects$/, methods: ['GET'], tool: 'radar.list_projects' },
  { pattern: /^\/api\/v1\/providers$/, methods: ['GET'], tool: 'radar.brain_status' },
  { pattern: /^\/api\/v1\/providers\/[^/]+\/health$/, methods: ['GET'], tool: 'radar.brain_status' },
  { pattern: /^\/api\/v1\/providers\/[^/]+\/health$/, methods: ['POST'], capability: 'radar.provider_health', write: true, roleTool: 'radar.dispatch_task' },
  { pattern: /^\/api\/v1\/execution-manifest$/, methods: ['GET'], tool: 'radar.brain_status' },
  { pattern: /^\/api\/v1\/clients(?:\/[^/]+(?:\/(?:rotate|revoke))?)?$/, methods: ['GET', 'POST'], capability: 'radar.clients', adminOnly: true, roleTool: 'radar.list_approvals' },
  { pattern: /^\/api\/v1\/integrations$/, methods: ['GET'], tool: 'radar.list_integrations' },
  { pattern: /^\/api\/v1\/integrations\/[^/]+\/health$/, methods: ['GET', 'POST'], tool: 'radar.check_integration' },
  { pattern: /^\/api\/v1\/approvals$/, methods: ['GET'], tool: 'radar.list_approvals' },
  { pattern: /^\/api\/v1\/approvals\/[^/]+$/, methods: ['GET'], tool: 'radar.get_approval' },
];

function principalRoles(principal) {
  if (Array.isArray(principal?.roles)) return principal.roles;
  if (typeof principal?.role === 'string') return [principal.role];
  return [];
}

function authorizeCapability(principal, capability, { write = false, adminOnly = false, roleTool = 'radar.get_context' } = {}) {
  const apiClient = principal.source === 'api-client';
  if (apiClient && adminOnly) return false;
  if (apiClient && (!Array.isArray(principal.allowedTools) || !principal.allowedTools.includes(capability))) return false;
  if (!apiClient) {
    const roles = principalRoles(principal);
    if (!roles.some((role) => canRoleExecuteTool(role, roleTool))) return false;
  }
  const scopes = Array.isArray(principal.scopes) ? principal.scopes : null;
  const requiredScope = adminOnly ? 'radar.admin' : write ? 'radar.write' : 'radar.read';
  if (scopes) return scopes.includes(requiredScope);
  return !apiClient;
}

function authorizeTool(principal, toolName) {
  const tool = TOOL_REGISTRY[toolName];
  if (!tool) return false;
  return authorizeCapability(principal, toolName, {
    write: tool.is_write_operation === true,
    adminOnly: tool.required_role === 'admin',
    roleTool: toolName,
  });
}

function authorizeFounder(principal) {
  return authorizeCapability(principal, 'radar.clients', { adminOnly: true, roleTool: 'radar.list_approvals' });
}

function authorizeChat(principal) {
  return authorizeCapability(principal, 'radar.chat', { roleTool: 'radar.get_context' });
}

function projectAllowed(principal, projectId) {
  if (principal.source !== 'api-client' || !projectId) return true;
  const restrictions = Array.isArray(principal.projectRestrictions) ? principal.projectRestrictions : [];
  return restrictions.length === 0 || restrictions.includes(projectId);
}

function projectsForPrincipal(principal, projects) {
  if (principal.source !== 'api-client') return projects;
  const restrictions = Array.isArray(principal.projectRestrictions) ? principal.projectRestrictions : [];
  return restrictions.length === 0 ? projects : projects.filter((project) => restrictions.includes(project.id));
}

function routeAuthorization(principal, path, method) {
  for (const policy of ROUTE_POLICIES) {
    if (!policy.pattern.test(path) || !policy.methods.includes(method)) continue;
    const allowed = policy.tool
      ? authorizeTool(principal, policy.tool)
      : authorizeCapability(principal, policy.capability, policy);
    if (allowed) return null;
    const admin = policy.adminOnly || (policy.tool && TOOL_REGISTRY[policy.tool]?.required_role === 'admin');
    return {
      code: admin ? 'FOUNDER_CONTROL_REQUIRED' : 'FORBIDDEN',
      message: admin ? 'Founder administration requires an authorized founder principal' : 'Caller is not authorized for this operation',
    };
  }
  return null;
}

function knownError(error) {
  return error && ['BrainServiceError', 'ConversationError', 'ChannelError', 'MasterIntelligenceError', 'ExecutionEngineError', 'TaskQueueError', 'ApiClientRegistryError'].includes(error.name);
}

function headerValue(request, name) {
  const value = request.headers[name.toLowerCase()];
  return typeof value === 'string' ? value.trim() : '';
}

export function createV1Routes({
  brain,
  conversations,
  apiClients,
  channels = null,
  authenticate,
  authorizedWorkspace = 'w_founder',
}) {
  if (!brain || !conversations || !authenticate) throw new Error('v1 route dependencies are required');

  async function ensureMatrixPairing(principal, workspace) {
    if (!authorizeFounder(principal)) return null;
    const channel = { provider: 'matrix', accountId: 'matrix-console', senderId: principal.principalId };
    if (conversations.resolveSender(workspace, principal.principalId, channel)) return channel;
    const challenge = conversations.createPairingChallenge({
      workspaceId: workspace,
      principalId: principal.principalId,
      channel,
    });
    conversations.confirmPairing({
      challengeId: challenge.challenge_id,
      token: challenge.token,
      confirmedBy: principal.principalId,
    });
    return channel;
  }

  return async function handleV1Route({ request, response, url, sendJson, readJson }) {
    if (!url.pathname.startsWith('/api/v1/')) return false;
    const requestId = headerValue(request, 'x-request-id') || `req_${randomUUID()}`;
    const responseHeaders = { 'x-request-id': requestId };
    const fail = (status, code, message) => sendJson(request, response, status, {
      success: false,
      error: { code, message, status },
      metadata: { request_id: requestId, source: 'rest-v1' },
    }, responseHeaders);
    try {
      const principal = await authenticate(request);
      if (!principal) return fail(401, 'UNAUTHENTICATED', 'A verified founder principal is required');
      const principalWorkspace = principal.workspaceId || authorizedWorkspace;
      const requestedWorkspace = headerValue(request, 'x-workspace-id') || url.searchParams.get('workspace_id') || principalWorkspace;
      if (requestedWorkspace !== principalWorkspace) return fail(403, 'WORKSPACE_FORBIDDEN', 'Requested workspace is not authorized for this principal');
      const workspace = principalWorkspace;
      const path = url.pathname;
      const method = request.method;
      const denied = routeAuthorization(principal, path, method);
      if (denied) return fail(403, denied.code, denied.message);
      const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJson(request) : {};
      const idempotencyKey = headerValue(request, 'idempotency-key') || body.idempotency_key || body.idempotencyKey || null;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !idempotencyKey) {
        return fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key is required for mutations');
      }
      const requestedProjectId = body.project_id || body.projectId || url.searchParams.get('project_id');
      if (!projectAllowed(principal, requestedProjectId)) return fail(403, 'PROJECT_FORBIDDEN', 'Project is not authorized for this API client');
      const data = (value) => sendJson(request, response, 200, {
        success: true,
        data: { ...value, request_id: requestId, workspace_id: workspace, source: principal.source },
      }, responseHeaders);

      if (path === '/api/v1/health' && method === 'GET') return data({ status: 'ok' });
      if (path === '/api/v1/brain/status' && method === 'GET') return data(brain.brainStatus(workspace));
      if (path === '/api/v1/chat' && method === 'POST') {
        const channel = body.channel?.provider
          ? body.channel
          : principal.source === 'api-client'
            ? null
            : await ensureMatrixPairing(principal, workspace);
        if (!channel) return fail(403, 'FOUNDER_CONTROL_REQUIRED', 'External API clients must use an explicitly paired channel');
        const ingested = conversations.ingest({
          text: body.message || body.content?.text,
          conversation_id: body.conversation_id,
          provider_message_id: body.provider_message_id || body.message_id,
          idempotency_key: idempotencyKey,
          attachments: body.attachments || [],
        }, { principal, workspaceId: workspace, channel });
        if (ingested.duplicate) return data({ status: 'DUPLICATE', duplicate: true, conversation_id: ingested.envelope.conversation_id, message_id: ingested.envelope.message_id });
        const result = await brain.chat({
          message: ingested.envelope.content.text,
          workspace_id: workspace,
          conversation_id: ingested.envelope.conversation_id,
          message_id: ingested.envelope.message_id,
          idempotency_key: idempotencyKey,
          principal_id: principal.principalId,
          channel,
          history: body.history || [],
          project_id: body.project_id || body.projectId,
        });
        if (result.error) return fail(502, result.error.code || 'EXECUTION_FAILED', result.error.message || 'Execution failed');
        return sendJson(request, response, result.status === 'AWAITING_APPROVAL' ? 202 : 200, {
          success: true,
          data: { ...result, request_id: requestId, workspace_id: workspace, source: principal.source, conversation_id: ingested.envelope.conversation_id, message_id: ingested.envelope.message_id },
        }, responseHeaders);
      }
      if (path === '/api/v1/conversations' && method === 'GET') return data({ conversations: conversations.listConversations(workspace) });
      if (path === '/api/v1/conversations' && method === 'POST') {
        const channel = body.channel || (principal.source === 'api-client' ? null : await ensureMatrixPairing(principal, workspace));
        if (!channel) return fail(403, 'FOUNDER_CONTROL_REQUIRED', 'External API clients must use an explicitly paired channel');
        const result = conversations.ingest(body, { principal, workspaceId: workspace, channel });
        return sendJson(request, response, result.duplicate ? 200 : 201, { success: true, data: { ...result, request_id: requestId, workspace_id: workspace, source: principal.source } }, responseHeaders);
      }
      const conversationMatch = path.match(/^\/api\/v1\/conversations\/([^/]+)$/);
      if (conversationMatch && method === 'GET') return data(conversations.getConversation(workspace, decodeURIComponent(conversationMatch[1])));
      if (path === '/api/v1/tasks' && method === 'GET') return data({ tasks: brain.listTasks(workspace) });
      if (path === '/api/v1/tasks' && method === 'POST') return sendJson(request, response, 202, { success: true, data: { ...brain.dispatchTask(workspace, { ...body, idempotency_key: idempotencyKey, actor_id: principal.principalId, permissions: principal.source === 'api-client' ? principal.allowedTools || [] : [] }), request_id: requestId, workspace_id: workspace, source: principal.source } }, responseHeaders);
      const taskMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)$/);
      if (taskMatch && method === 'GET') return data(brain.getTask(workspace, decodeURIComponent(taskMatch[1])));
      const cancelMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)\/cancel$/);
      if (cancelMatch && method === 'POST') return data(brain.cancelTask(workspace, decodeURIComponent(cancelMatch[1]), body.reason));
      if (path === '/api/v1/agents' && method === 'GET') return data(brain.listAgents(workspace, url.searchParams.get('category') || 'auto'));
      const agentMatch = path.match(/^\/api\/v1\/agents\/([^/]+)$/);
      if (agentMatch && method === 'GET') return data(brain.getAgent(workspace, decodeURIComponent(agentMatch[1])));
      if (path === '/api/v1/memory/search' && (method === 'GET' || method === 'POST')) {
        const query = method === 'GET' ? url.searchParams.get('query') : body.query;
        return data(brain.search(workspace, query, { limit: body.limit || Number(url.searchParams.get('limit')), offset: body.offset || Number(url.searchParams.get('offset')), projectId: requestedProjectId }));
      }
      if (path === '/api/v1/memory/records' && method === 'GET') return data(brain.recall(workspace, { limit: Number(url.searchParams.get('limit')) || 20 }));
      if (path === '/api/v1/memory/records' && method === 'POST') return sendJson(request, response, 201, { success: true, data: { ...brain.remember(workspace, body.content), idempotency_key: idempotencyKey, request_id: requestId, workspace_id: workspace, source: principal.source } }, responseHeaders);
      if (path === '/api/v1/projects' && method === 'GET') return data({ projects: projectsForPrincipal(principal, brain.listProjects(workspace)) });
      if (path === '/api/v1/providers' && method === 'GET') return data({ providers: brain.listProviders(workspace) });
      const providerMatch = path.match(/^\/api\/v1\/providers\/([^/]+)\/health$/);
      if (providerMatch && (method === 'GET' || method === 'POST')) return data(await brain.checkProvider(workspace, decodeURIComponent(providerMatch[1]), body.model_id || body.modelId || null));
      if (path === '/api/v1/execution-manifest' && method === 'GET') return data({ agents: brain.listExecutionManifest(workspace) });
      if (path === '/api/v1/clients' && method === 'GET') {
        if (!authorizeFounder(principal) || !apiClients) return fail(403, 'FOUNDER_CONTROL_REQUIRED', 'Only the founder control interface can manage API clients');
        return data({ clients: apiClients.list().filter((client) => client.workspaceId === workspace) });
      }
      if (path === '/api/v1/clients' && method === 'POST') {
        if (!authorizeFounder(principal) || !apiClients) return fail(403, 'FOUNDER_CONTROL_REQUIRED', 'Only the founder control interface can manage API clients');
        const clientWorkspace = body.workspaceId || body.workspace_id || workspace;
        if (clientWorkspace !== workspace) return fail(403, 'WORKSPACE_FORBIDDEN', 'API clients must be registered in the authenticated workspace');
        const client = apiClients.register({ ...body, workspaceId: workspace }, { actor: principal.principalId });
        return sendJson(request, response, 201, { success: true, data: { ...client, request_id: requestId, workspace_id: workspace, source: principal.source } }, responseHeaders);
      }
      const clientMatch = path.match(/^\/api\/v1\/clients\/([^/]+)(?:\/(rotate|revoke))?$/);
      if (clientMatch && (method === 'GET' || method === 'POST')) {
        if (!authorizeFounder(principal) || !apiClients) return fail(403, 'FOUNDER_CONTROL_REQUIRED', 'Only the founder control interface can manage API clients');
        const clientId = decodeURIComponent(clientMatch[1]);
        const action = clientMatch[2];
        const client = apiClients.get(clientId);
        if (client.workspaceId !== workspace) return fail(403, 'WORKSPACE_FORBIDDEN', 'API client does not belong to the authenticated workspace');
        if (!action && method === 'GET') return data(client);
        if (action === 'rotate' && method === 'POST') return data(apiClients.rotate(clientId, { actor: principal.principalId }));
        if (action === 'revoke' && method === 'POST') return data(apiClients.revoke(clientId, { actor: principal.principalId }));
      }
      if (path === '/api/v1/integrations' && method === 'GET') return data({ integrations: brain.listIntegrations(workspace) });
      const integrationMatch = path.match(/^\/api\/v1\/integrations\/([^/]+)\/health$/);
      if (integrationMatch && (method === 'GET' || method === 'POST')) return data(brain.checkIntegration(workspace, decodeURIComponent(integrationMatch[1])));
      if (path === '/api/v1/approvals' && method === 'GET') return data({ approvals: brain.listApprovals(workspace) });
      const approvalMatch = path.match(/^\/api\/v1\/approvals\/([^/]+)$/);
      if (approvalMatch && method === 'GET') return data(brain.getApproval(workspace, decodeURIComponent(approvalMatch[1])));
      return fail(404, 'NOT_FOUND', 'API v1 route not found');
    } catch (error) {
      if (knownError(error)) return fail(error.status || 400, error.code || 'REQUEST_FAILED', error.message);
      return fail(500, 'INTERNAL_ERROR', 'Request could not be completed');
    }
  };
}
