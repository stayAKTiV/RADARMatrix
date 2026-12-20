import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceStore } from '../mcp-server/src/runtime/workspace-store.mjs';
import { SupabaseWorkspaceStore } from '../mcp-server/src/runtime/supabase-store.mjs';
import { BrandGateway } from '../mcp-server/src/runtime/brand-gateway.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const adminStatus = require('../mcp-server/src/runtime/admin-status.cjs');
const durableMemory = require('../mcp-server/src/runtime/memory-store-durable.cjs');
const modelProvider = require('../mcp-server/src/runtime/model-provider.cjs');
const controlCentre = require('../mcp-server/src/runtime/control-centre.cjs');
const projectIntelligence = require('../mcp-server/src/runtime/project-intelligence.cjs');
import { inspectProjectsWithGitHub } from '../mcp-server/src/runtime/github-project-health.mjs';
import { createConfiguredCloudflareProjectAuthenticator } from './cloudflare-access-auth.mjs';
const { createTaskQueue } = require('../mcp-server/src/runtime/task-queue.cjs');
const { createNotificationStore } = require('../mcp-server/src/runtime/notifications.cjs');
const { createExtensionRegistry } = require('../mcp-server/src/runtime/extensions.cjs');
const loopEngine = require('../mcp-server/src/runtime/agent-loop-engine.cjs');
const { computeAnalytics, monitorOnce } = require('../mcp-server/src/runtime/analytics.cjs');

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '0.0.0.0';
const workspaceId = process.env.RADARMATRIX_WORKSPACE_ID || 'w_dev';
const runtimeMode = process.env.RADARMATRIX_RUNTIME_MODE || 'development';
const callerId = process.env.RADARMATRIX_CALLER_ID || (runtimeMode === 'development' ? 'admin_123' : '');
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

export async function createRuntime() {
  const storageMode = process.env.RADARMATRIX_STORAGE || (runtimeMode === 'production' ? 'supabase' : 'json');
  const store = storageMode === 'supabase'
    ? new SupabaseWorkspaceStore({ workspaceId })
    : new WorkspaceStore(process.env.RADARMATRIX_DATA_FILE || join(root, '../../.data/workspace.json'));
  const memoryDir = process.env.RADARMATRIX_MEMORY_DIR || join(root, '../../.data/memory');
  // Optional durable task queue for the control centre task observatory.
  // Only configured when the owner explicitly provides a queue file path;
  // otherwise the observatory honestly reports unavailable.
  const taskQueue = process.env.RADARMATRIX_TASK_QUEUE_PATH
    ? createTaskQueue({ filePath: process.env.RADARMATRIX_TASK_QUEUE_PATH })
    : null;
  // Persistent founder notification centre. The file location is configurable;
  // the store is created empty on first use, never pre-populated.
  const notifier = createNotificationStore({
    filePath: process.env.RADARMATRIX_NOTIFICATION_FILE || join(root, '../../.data/notifications.json'),
  });
  // Durable extension registry with controlled lifecycle and permission model.
  const extensions = createExtensionRegistry({
    filePath: process.env.RADARMATRIX_EXTENSION_REGISTRY || join(root, '../../.data/extensions.json'),
  });
  try {
    await store.init();
    // Durable governed memory store: initialized on server start. A corrupt
    // snapshot fails closed (createDurableMemoryStore throws) rather than
    // silently starting empty.
    const memoryStore = durableMemory.createDurableMemoryStore({ dataDir: memoryDir });
    return { store, gateway: new BrandGateway(store), storageMode, memoryStore, taskQueue, notifier, extensions, runtimeError: null };
  } catch (error) {
    if (runtimeMode === 'production') return { store: null, gateway: null, storageMode, memoryStore: null, taskQueue, notifier, extensions, runtimeError: error.message };
    throw error;
  }
}

function safePath(requestUrl) {
  const pathname = decodeURIComponent(new URL(requestUrl, `http://localhost:${port}`).pathname);
  const requested = pathname === '/' ? '/index.html' : pathname;
  const absolute = normalize(join(root, requested));
  return absolute.startsWith(root) ? absolute : null;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function contextFor(request, authenticatedContext = null) {
  if (authenticatedContext) {
    return {
      caller_id: authenticatedContext.caller_id,
      workspace_id: authenticatedContext.workspace_id,
      request_id: authenticatedContext.request_id || `ui_${Date.now()}`,
    };
  }
  const requestCaller = runtimeMode === 'development' ? (request.headers['x-radarmatrix-caller-id'] || callerId) : callerId;
  return { caller_id: requestCaller, workspace_id: workspaceId, request_id: `ui_${Date.now()}` };
}

export function createRequestHandler(
  { gateway, storageMode, runtimeError, memoryStore = null, liveChecks = {}, approvalLedger = adminStatus.createApprovalLedger(), taskQueue = null, notifier = null, extensions = null },
  { authenticateRequest = createConfiguredCloudflareProjectAuthenticator({ workspaceId }), requireTrustedProjectAuth = runtimeMode !== 'development', githubReadonlyAdapter = null, githubAuthorityFor = null } = {},
) {
  const liveCheckState = { ...liveChecks };
  return async (request, response) => {
    const url = new URL(request.url || '/', `http://localhost:${port}`);
    if (url.pathname.startsWith('/api/')) {
      try {
        if (runtimeMode !== 'development' && !callerId
          && !(url.pathname.startsWith('/api/projects') && typeof authenticateRequest === 'function')) {
          sendJson(response, 503, { success: false, error: { code: 'AUTH_CONFIGURATION_REQUIRED', message: 'Production authentication is not configured', status: 503 } });
          return;
        }
        if (runtimeError || !gateway) {
          sendJson(response, 503, { success: false, error: { code: 'STORAGE_CONFIGURATION_REQUIRED', message: 'Production storage is not configured; no workspace data or mutations are available.', status: 503 } });
          return;
        }
        const invoke = (tool, params, requestBody = {}) => gateway.invoke({ tool, params: { ...params, workspace_id: workspaceId }, context: contextFor(request), approval: requestBody.approval, consent: requestBody.consent });
        if (request.method === 'GET' && url.pathname === '/api/health') {
          sendJson(response, 200, { success: true, data: { ok: true, storage: storageMode, runtime: runtimeMode, mutations_paused: true } });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/tasks') {
          // Submit work to the agent loop. UNDERSTAND happens before QUEUED:
          // the project and executing agent are resolved by the loop engine,
          // and unroutable work is rejected rather than guessed. The caller
          // identity comes from the authenticated context, never the body.
          if (!taskQueue) {
            sendJson(response, 503, { success: false, error: { code: 'TASK_QUEUE_UNAVAILABLE', message: 'Set RADARMATRIX_TASK_QUEUE_PATH to enable the durable task queue', status: 503 } });
            return;
          }
          const body = await readJson(request);
          try {
            const result = loopEngine.submitTask(taskQueue, {
              text: body.text,
              input: body.input || null,
              projectId: body.projectId || null,
              departmentId: body.departmentId || null,
              priority: body.priority || 'P2',
              requiresApproval: body.requiresApproval === true,
              collaborate: body.collaborate === true,
            });
            sendJson(response, 201, { success: true, data: { task: result.task, resolution: result.resolution } });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'TASK_SUBMISSION_FAILED', message: error.message, status } });
          }
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/agents') {
          const category = url.searchParams.get('category') || undefined;
          const result = await invoke('radar.list_agents', { category });
          sendJson(response, result.success ? 200 : result.error.status, result);
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/task-routing/plan') {
          const body = await readJson(request);
          const result = await invoke('radar.plan_task', { goal: body.goal, category: body.category });
          sendJson(response, result.success ? 200 : result.error.status, result);
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/workspace') {
          const result = await invoke('radar.get_context', {});
          sendJson(response, result.success ? 200 : result.error.status, result);
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/assets') {
          const body = await readJson(request);
          const result = await invoke('radar.remember', { asset: { name: body.name, type: body.type, description: body.description, tags: body.tags } }, { approval: body.approval });
          sendJson(response, result.success ? 201 : result.error.status, result);
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/content') {
          const body = await readJson(request);
          const result = await invoke('radar.remember', { content: { title: body.title, format: body.format, channel: body.channel }, requires_consent: Boolean(body.requires_consent) }, { approval: body.approval, consent: body.consent });
          sendJson(response, result.success ? 201 : result.error.status, result);
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/emergency-stop') {
          const body = await readJson(request);
          const result = await invoke('radar.record_decision', { action: 'emergency_stop', reason: body.reason || 'Operator emergency stop' }, { approval: { approved: true } });
          sendJson(response, result.success ? 200 : result.error.status, result);
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/status') {
          // Read-only view of the canonical agent/skill/integration state.
          // Connection state comes only from a live check that actually ran;
          // without one it stays UNKNOWN and no integration is operational.
          const status = adminStatus.buildAdminStatus({ approvalLedger, liveChecks: liveCheckState });
          sendJson(response, 200, { success: true, data: status });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/overview') {
          // Control centre organisation overview: actual registry, catalogue
          // and queue state. Read-only; no credentials are returned.
          sendJson(response, 200, { success: true, data: controlCentre.organisationOverview({ taskQueue }) });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/tasks') {
          // Task observatory: real task queue contents. Honestly unavailable
          // when no queue file is configured.
          sendJson(response, 200, { success: true, data: controlCentre.taskObservatory({ taskQueue }) });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/extensions') {
          // Extension registry: durable, controlled lifecycle state.
          const registry = extensions || { list: () => controlCentre.extensionRegistry().extensions, permissionReview: () => [] };
          sendJson(response, 200, { success: true, data: { extensions: registry.list(), lifecycle: controlCentre.EXTENSION_LIFECYCLE } });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/extensions/permissions') {
          // Permission review: requested permissions, risk and approvals.
          const registry = extensions || { permissionReview: () => [] };
          sendJson(response, 200, { success: true, data: registry.permissionReview() });
          return;
        }
        {
          // Extension lifecycle actions: discover/review/install/configure/
          // enable/disable/remove. Actor identity always comes from the
          // authenticated caller, never from the request body.
          const match = url.pathname.match(/^\/api\/admin\/extensions\/([A-Za-z0-9_-]+)\/(discover|review|install|configure|enable|disable|remove)$/);
          const discoverMatch = request.method === 'POST' && url.pathname === '/api/admin/extensions/discover';
          if ((request.method === 'POST' && match) || discoverMatch) {
            if (!extensions) {
              sendJson(response, 503, { success: false, error: { code: 'EXTENSION_REGISTRY_UNAVAILABLE', message: 'Extension registry is not initialized', status: 503 } });
              return;
            }
            const body = await readJson(request);
            const actorId = contextFor(request).caller_id;
            try {
              let result;
              if (discoverMatch) {
                result = extensions.discover(body);
              } else {
                const [, id, action] = match;
                if (action === 'review') result = extensions.review(id, { actorId, trustLevel: body.trustLevel, note: body.note });
                else if (action === 'install') result = extensions.install(id, { actorId });
                else if (action === 'configure') result = extensions.configure(id, { actorId, configuration: body.configuration || {} });
                else if (action === 'enable') result = extensions.enable(id, { actorId, approval: body.approval });
                else if (action === 'disable') result = extensions.disable(id, { actorId });
                else if (action === 'remove') result = extensions.remove(id, { actorId });
              }
              sendJson(response, 200, { success: true, data: result });
            } catch (error) {
              const status = error.status || 400;
              sendJson(response, status, { success: false, error: { code: error.code || 'EXTENSION_ACTION_FAILED', message: error.message, status } });
            }
            return;
          }
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/permissions') {
          sendJson(response, 200, { success: true, data: controlCentre.permissionReview() });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/mcp-tools') {
          sendJson(response, 200, { success: true, data: controlCentre.mcpToolDiscovery() });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/connectors') {
          // Connector management: discovery vs authorization vs live
          // connection state. Never claims connected without a real check.
          sendJson(response, 200, { success: true, data: controlCentre.connectorManagement({ liveChecks: liveCheckState }) });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/departments') {
          // Department operations: leads, capabilities and real work queues.
          sendJson(response, 200, { success: true, data: controlCentre.departmentOperations({ taskQueue }) });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/admin/analytics') {
          // Operational analytics computed from real task execution history.
          sendJson(response, 200, { success: true, data: computeAnalytics({ taskQueue }) });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/monitor') {
          // One continuous-monitoring pass: observe queue health and emit
          // real, idempotent founder notifications for relevant conditions.
          sendJson(response, 200, { success: true, data: monitorOnce({ taskQueue, notifier }) });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/notifications') {
          // Founder notification centre: real events only, newest first.
          // Without ?all=1 the founder's surface priority threshold applies.
          if (!notifier) {
            sendJson(response, 503, { success: false, error: { code: 'NOTIFIER_UNAVAILABLE', message: 'Notification store is not initialized', status: 503 } });
            return;
          }
          const all = url.searchParams.get('all') === '1';
          const unreadOnly = url.searchParams.get('unread') === '1';
          const notes = all ? notifier.listAll({ unreadOnly }) : notifier.list({ unreadOnly });
          sendJson(response, 200, { success: true, data: { notifications: notes, summary: notifier.summary(), channels: notifier.channelStates() } });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/notifications/read') {
          if (!notifier) {
            sendJson(response, 503, { success: false, error: { code: 'NOTIFIER_UNAVAILABLE', message: 'Notification store is not initialized', status: 503 } });
            return;
          }
          const body = await readJson(request);
          try {
            const result = body.id ? notifier.markRead(body.id) : notifier.markAllRead();
            sendJson(response, 200, { success: true, data: result });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'NOTIFICATION_READ_FAILED', message: error.message, status } });
          }
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/notifications/preferences') {
          if (!notifier) {
            sendJson(response, 503, { success: false, error: { code: 'NOTIFIER_UNAVAILABLE', message: 'Notification store is not initialized', status: 503 } });
            return;
          }
          sendJson(response, 200, { success: true, data: { preferences: notifier.getPreferences(), channels: notifier.channelStates() } });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/notifications/preferences') {
          if (!notifier) {
            sendJson(response, 503, { success: false, error: { code: 'NOTIFIER_UNAVAILABLE', message: 'Notification store is not initialized', status: 503 } });
            return;
          }
          const body = await readJson(request);
          try {
            const preferences = notifier.updatePreferences({ minPriority: body.minPriority, batching: body.batching, channels: body.channels });
            sendJson(response, 200, { success: true, data: { preferences, channels: notifier.channelStates() } });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'PREFERENCES_UPDATE_FAILED', message: error.message, status } });
          }
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/check-connection') {
          // Live connection check for the model-provider integration. The
          // result is recorded and reflected in the admin status view.
          const check = await modelProvider.checkConnection({});
          liveCheckState[modelProvider.CATALOGUE_RECORD_ID] = check;
          sendJson(response, 200, { success: true, data: check });
          return;
        }
        if (request.method === 'GET' && url.pathname === '/api/memory') {
          if (!memoryStore) {
            sendJson(response, 503, { success: false, error: { code: 'MEMORY_STORE_UNAVAILABLE', message: 'Durable memory store is not initialized', status: 503 } });
            return;
          }
          const agentId = url.searchParams.get('agentId');
          const scope = url.searchParams.get('scope') || null;
          const projectId = url.searchParams.get('projectId') || null;
          const sessionId = url.searchParams.get('sessionId') || null;
          try {
            const result = memoryStore.read(agentId, { scope, projectId, sessionId });
            sendJson(response, 200, { success: true, data: result });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'MEMORY_READ_FAILED', message: error.message, status } });
          }
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/memory') {
          if (!memoryStore) {
            sendJson(response, 503, { success: false, error: { code: 'MEMORY_STORE_UNAVAILABLE', message: 'Durable memory store is not initialized', status: 503 } });
            return;
          }
          const body = await readJson(request);
          try {
            const record = memoryStore.write(body.agentId, {
              scope: body.scope,
              content: body.content,
              projectId: body.projectId,
              sessionId: body.sessionId,
              provenance: body.provenance,
              source: body.source,
              tags: body.tags,
              verifiedBy: body.verifiedBy,
              expiresAt: body.expiresAt,
            });
            sendJson(response, 201, { success: true, data: record });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'MEMORY_WRITE_FAILED', message: error.message, status } });
          }
          return;
        }
        if (request.method === 'POST' && url.pathname === '/api/admin/approvals') {
          // Approval decisions go through the skill-import approval gate.
          // The approver identity is the authenticated caller, never a body field.
          const body = await readJson(request);
          const approverId = contextFor(request).caller_id;
          try {
            const result = approvalLedger.decide({ skillId: body.skillId, decision: body.decision, approverId, reason: body.reason || null });
            sendJson(response, 200, { success: true, data: result });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'APPROVAL_FAILED', message: error.message, status } });
          }
          return;
        }
        // --- Project Intelligence (read-only) --------------------------------
        // The project catalogue is organisational knowledge. These routes are
        // read-only: any mutation attempt is rejected. Cross-workspace access
        // is refused when a caller declares a different workspace.
        if (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')) {
          let projectContext = null;
          if (typeof authenticateRequest === 'function') {
            try {
              projectContext = await authenticateRequest(request);
            } catch {
              sendJson(response, 401, { success: false, error: { code: 'AUTHENTICATION_FAILED', message: 'Project access requires a valid authenticated session', status: 401 } });
              return;
            }
            if (!projectContext || typeof projectContext.caller_id !== 'string' || !projectContext.caller_id.trim()
              || typeof projectContext.workspace_id !== 'string' || !projectContext.workspace_id.trim()) {
              sendJson(response, 401, { success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Project access requires a verified caller and workspace identity', status: 401 } });
              return;
            }
            const permissions = Array.isArray(projectContext.permissions) ? projectContext.permissions : [];
            if (!permissions.includes('projects:read') && !permissions.includes('*')) {
              sendJson(response, 403, { success: false, error: { code: 'PROJECT_READ_FORBIDDEN', message: 'The authenticated caller does not have projects:read permission', status: 403 } });
              return;
            }
          } else if (requireTrustedProjectAuth) {
            sendJson(response, 503, { success: false, error: { code: 'PROJECT_AUTHENTICATOR_UNAVAILABLE', message: 'Production project access is disabled until a trusted authentication adapter is configured', status: 503 } });
            return;
          } else {
            // Development-only identity shim. Never enabled in production.
            projectContext = contextFor(request);
          }
          if (projectContext.workspace_id !== workspaceId) {
            sendJson(response, 403, { success: false, error: { code: 'WORKSPACE_MISMATCH', message: 'Project data is scoped to the authenticated workspace', status: 403 } });
            return;
          }
          if (request.method !== 'GET') {
            sendJson(response, 405, { success: false, error: { code: 'PROJECT_MUTATION_FORBIDDEN', message: 'Project intelligence is read-only; mutations are not permitted through this API', status: 405 } });
            return;
          }
          try {
            if (url.pathname === '/api/projects') {
              sendJson(response, 200, { success: true, data: { workspaceId, projects: projectIntelligence.listProjects() } });
              return;
            }
            if (url.pathname === '/api/projects/overview') {
              sendJson(response, 200, { success: true, data: { workspaceId, ...projectIntelligence.projectOverview() } });
              return;
            }
            if (url.pathname === '/api/projects/search') {
              const result = projectIntelligence.searchProjects({
                q: url.searchParams.get('q'),
                name: url.searchParams.get('name'),
                domain: url.searchParams.get('domain'),
                classification: url.searchParams.get('classification'),
                repository: url.searchParams.get('repository'),
              });
              sendJson(response, 200, { success: true, data: { workspaceId, count: result.length, projects: result } });
              return;
            }
            if (url.pathname === '/api/projects/issues') {
              sendJson(response, 200, { success: true, data: { workspaceId, ...projectIntelligence.detectIssues() } });
              return;
            }
            if (url.pathname === '/api/projects/health') {
              sendJson(response, 200, { success: true, data: { workspaceId, ...projectIntelligence.projectHealthReport() } });
              return;
            }
            if (url.pathname === '/api/projects/github-health') {
              const report = await inspectProjectsWithGitHub({
                projects: projectIntelligence.listProjects(),
                adapter: githubReadonlyAdapter,
                authorityFor: githubAuthorityFor,
              });
              sendJson(response, 200, { success: true, data: { workspaceId, ...report } });
              return;
            }
            if (url.pathname === '/api/projects/assignments') {
              sendJson(response, 200, { success: true, data: { workspaceId, assignments: projectIntelligence.projectAgentAssignments() } });
              return;
            }
            const detail = url.pathname.match(/^\/api\/projects\/([a-z0-9-]+)$/);
            if (detail) {
              sendJson(response, 200, { success: true, data: { workspaceId, project: projectIntelligence.getProject(detail[1]) } });
              return;
            }
            const sub = url.pathname.match(/^\/api\/projects\/([a-z0-9-]+)\/(agents|health)$/);
            if (sub) {
              const project = projectIntelligence.getProject(sub[1]);
              if (sub[2] === 'agents') {
                const assignment = projectIntelligence.projectAgentAssignments().find((a) => a.projectId === sub[1]);
                sendJson(response, 200, { success: true, data: { workspaceId, projectId: sub[1], ...assignment } });
              } else {
                const report = projectIntelligence.projectHealthReport();
                sendJson(response, 200, { success: true, data: { workspaceId, project: report.projects.find((p) => p.projectId === sub[1]) || null, github: report.github } });
              }
              return;
            }
            sendJson(response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'Project route not found', status: 404 } });
          } catch (error) {
            const status = error.status || 400;
            sendJson(response, status, { success: false, error: { code: error.code || 'PROJECT_INTELLIGENCE_FAILED', message: error.message, status } });
          }
          return;
        }
        sendJson(response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'API route not found', status: 404 } });
      } catch (error) {
        const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        sendJson(response, status, { success: false, error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON', message: status === 413 ? 'Request body is too large' : 'Request body must be valid JSON', status } });
      }
      return;
    }
    const path = safePath(request.url || '/');
    if (!path) { response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); response.end('Bad request'); return; }
    try {
      const body = await readFile(path);
      response.writeHead(200, { 'content-type': contentTypes[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      response.end(body);
    } catch { response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); response.end('Not found'); }
  };
}

if (process.env.RADARMATRIX_NO_LISTEN !== '1') {
  const runtime = await createRuntime();
  const server = createServer(createRequestHandler(runtime));
  server.listen(port, host, () => {
    console.log(`RADARMatrix Brand Studio running at http://${host}:${port}`);
    console.log(`Workspace storage: ${runtime.storageMode}`);
    console.log(`Development caller: ${callerId || 'not configured'}`);
  });
}
