import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrainService } = require('../apps/mcp-server/src/runtime/master-intelligence.cjs');
const { createConversationService } = require('../apps/mcp-server/src/channels/conversation-service.cjs');
const { createV1Routes } = await import('../apps/matrix-api/v1-routes.mjs');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function fixture() {
  const brain = createBrainService({ runtimeMode: 'test' });
  const conversations = createConversationService({ runtimeMode: 'test' });
  const records = [{ clientId: 'client_test', workspaceId: 'w_client' }];
  const get = (clientId) => {
    const client = records.find((candidate) => candidate.clientId === clientId);
    if (!client) {
      const error = new Error('API client not found');
      error.name = 'ApiClientRegistryError';
      error.code = 'CLIENT_NOT_FOUND';
      error.status = 404;
      throw error;
    }
    return client;
  };
  const apiClients = {
    list: () => records.map((client) => ({ ...client })),
    get,
    register: (input) => {
      const client = { clientId: 'client_registered', clientName: input.clientName, workspaceId: input.workspaceId };
      records.push(client);
      return { ...client, rawKey: 'raw-once' };
    },
    rotate: (clientId) => ({ ...get(clientId), rawKey: 'rotated-once' }),
    revoke: (clientId) => ({ ...get(clientId), revokedAt: '2027-01-01T00:00:00.000Z' }),
  };
  const handler = createV1Routes({
    brain,
    conversations,
    apiClients,
    authorizedWorkspace: 'w_founder',
    authenticate: async (request) => {
      if (request.headers.authorization === 'Bearer founder') return { principalId: 'founder', source: 'matrix-console', roles: ['admin'], scopes: ['radar.read', 'radar.write', 'radar.admin'] };
      if (request.headers.authorization === 'Bearer viewer') return { principalId: 'viewer', source: 'test', roles: ['viewer'], scopes: ['radar.read'] };
      if (request.headers.authorization === 'Bearer client-key') return { principalId: 'client_test', source: 'api-client', workspaceId: 'w_client', roles: [], scopes: ['radar.read'], allowedTools: ['radar.brain_status', 'radar.get_context'] };
      if (request.headers.authorization === 'Bearer project-client') return { principalId: 'project_client', source: 'api-client', workspaceId: 'w_client', roles: [], scopes: ['radar.read', 'radar.write'], allowedTools: ['radar.chat', 'radar.dispatch_task', 'radar.memory_search'], projectRestrictions: ['project_allowed'] };
      return null;
    },
  });
  return { handler, brain, conversations };
}

function request(method, path, { body = {}, headers = {} } = {}) {
  return {
    method,
    url: path,
    headers: { authorization: 'Bearer founder', ...headers },
    body,
  };
}

async function invoke(handler, req) {
  const result = { status: null, payload: null, headers: {} };
  const response = {};
  const sendJson = (_request, _response, status, payload, headers = {}) => {
    result.status = status;
    result.payload = payload;
    result.headers = headers;
  };
  const readJson = async () => req.body;
  const url = new URL(req.url, 'http://localhost');
  await handler({ request: req, response, url, sendJson, readJson });
  return result;
}

test('v1 rejects anonymous callers', async () => {
  const { handler } = fixture();
  const result = await invoke(handler, request('GET', '/api/v1/brain/status', { headers: { authorization: '' } }));
  assert.equal(result.status, 401);
  assert.equal(result.payload.error.code, 'UNAUTHENTICATED');
});

test('v1 derives workspace and request metadata from the authenticated principal', async () => {
  const { handler } = fixture();
  const result = await invoke(handler, request('GET', '/api/v1/brain/status', { headers: { 'x-request-id': 'req-test' } }));
  assert.equal(result.status, 200);
  assert.equal(result.payload.data.workspace_id, 'w_founder');
  assert.equal(result.payload.data.request_id, 'req-test');
  assert.equal(result.payload.data.source, 'matrix-console');
  assert.equal(result.headers['x-request-id'], 'req-test');
});

test('v1 rejects cross-workspace requests', async () => {
  const { handler } = fixture();
  const result = await invoke(handler, request('GET', '/api/v1/brain/status', { headers: { 'x-workspace-id': 'w_other' } }));
  assert.equal(result.status, 403);
  assert.equal(result.payload.error.code, 'WORKSPACE_FORBIDDEN');
});

test('v1 mutations require idempotency keys and memory writes are real', async () => {
  const { handler } = fixture();
  const missing = await invoke(handler, request('POST', '/api/v1/memory/records', { body: { content: 'hello' } }));
  assert.equal(missing.status, 400);
  assert.equal(missing.payload.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const written = await invoke(handler, request('POST', '/api/v1/memory/records', { body: { content: 'hello', idempotency_key: 'memo-1' } }));
  assert.equal(written.status, 201);
  assert.ok(written.payload.data.memory_id);
  const found = await invoke(handler, request('GET', '/api/v1/memory/search?query=hello'));
  assert.equal(found.status, 200);
  assert.equal(found.payload.data.total, 1);
});

test('API clients are workspace scoped and cannot manage founder clients', async () => {
  const { handler } = fixture();
  const status = await invoke(handler, request('GET', '/api/v1/brain/status', { headers: { authorization: 'Bearer client-key', 'x-workspace-id': 'w_client' } }));
  assert.equal(status.status, 200);
  assert.equal(status.payload.data.workspace_id, 'w_client');
  const forbiddenWorkspace = await invoke(handler, request('GET', '/api/v1/brain/status', { headers: { authorization: 'Bearer client-key', 'x-workspace-id': 'w_founder' } }));
  assert.equal(forbiddenWorkspace.status, 403);
  const forbiddenManagement = await invoke(handler, request('GET', '/api/v1/clients', { headers: { authorization: 'Bearer client-key', 'x-workspace-id': 'w_client' } }));
  assert.equal(forbiddenManagement.status, 403);
  assert.equal(forbiddenManagement.payload.error.code, 'FOUNDER_CONTROL_REQUIRED');
});

test('founder can register a client and receives the raw key only once', async () => {
  const { handler } = fixture();
  const result = await invoke(handler, request('POST', '/api/v1/clients', { body: { clientName: 'External AI', workspaceId: 'w_founder', idempotency_key: 'client-1' } }));
  assert.equal(result.status, 201);
  assert.equal(result.payload.data.rawKey, 'raw-once');
  const listed = await invoke(handler, request('GET', '/api/v1/clients'));
  assert.equal(listed.status, 200);
  assert.equal(JSON.stringify(listed.payload).includes('raw-once'), false);
  const crossWorkspaceRegistration = await invoke(handler, request('POST', '/api/v1/clients', { body: { clientName: 'Other workspace', workspaceId: 'w_other', idempotency_key: 'client-cross' } }));
  assert.equal(crossWorkspaceRegistration.status, 403);
  assert.equal(crossWorkspaceRegistration.payload.error.code, 'WORKSPACE_FORBIDDEN');
  const otherWorkspaceClient = await invoke(handler, request('GET', '/api/v1/clients/client_test'));
  assert.equal(otherWorkspaceClient.status, 403);
  assert.equal(otherWorkspaceClient.payload.error.code, 'WORKSPACE_FORBIDDEN');
});

test('v1 enforces founder roles, API-client tool grants, and pairing authority', async () => {
  const { handler } = fixture();
  const viewerWrite = await invoke(handler, request('POST', '/api/v1/memory/records', {
    headers: { authorization: 'Bearer viewer' },
    body: { content: 'denied', idempotency_key: 'viewer-write' },
  }));
  assert.equal(viewerWrite.status, 403);
  assert.equal(viewerWrite.payload.error.code, 'FORBIDDEN');
  const viewerApprovals = await invoke(handler, request('GET', '/api/v1/approvals', { headers: { authorization: 'Bearer viewer' } }));
  assert.equal(viewerApprovals.status, 403);
  assert.equal(viewerApprovals.payload.error.code, 'FOUNDER_CONTROL_REQUIRED');
  const clientWrite = await invoke(handler, request('POST', '/api/v1/memory/records', {
    headers: { authorization: 'Bearer client-key', 'x-workspace-id': 'w_client' },
    body: { content: 'denied', idempotency_key: 'client-write' },
  }));
  assert.equal(clientWrite.status, 403);
  assert.equal(clientWrite.payload.error.code, 'FORBIDDEN');
  const clientChat = await invoke(handler, request('POST', '/api/v1/chat', {
    headers: { authorization: 'Bearer client-key', 'x-workspace-id': 'w_client' },
    body: { message: 'denied', idempotency_key: 'client-chat' },
  }));
  assert.equal(clientChat.status, 403);
  assert.equal(clientChat.payload.error.code, 'FORBIDDEN');
  const projectDenied = await invoke(handler, request('POST', '/api/v1/tasks', {
    headers: { authorization: 'Bearer project-client', 'x-workspace-id': 'w_client' },
    body: { goal: 'denied project', project_id: 'project_denied', idempotency_key: 'project-denied' },
  }));
  assert.equal(projectDenied.status, 403);
  assert.equal(projectDenied.payload.error.code, 'PROJECT_FORBIDDEN');
  const viewerPairing = await invoke(handler, request('POST', '/api/v1/chat', {
    headers: { authorization: 'Bearer viewer' },
    body: { message: 'denied', idempotency_key: 'viewer-chat' },
  }));
  assert.equal(viewerPairing.status, 403);
  assert.equal(viewerPairing.payload.error.code, 'FOUNDER_CONTROL_REQUIRED');
});

test('v1 unknown routes fail closed', async () => {
  const { handler } = fixture();
  const result = await invoke(handler, request('GET', '/api/v1/not-a-route'));
  assert.equal(result.status, 404);
  assert.equal(result.payload.error.code, 'NOT_FOUND');
});

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}: ${error.stack || error.message}`);
    }
  }
  console.log(`API v1 tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  if (result.failed) process.exit(1);
}
