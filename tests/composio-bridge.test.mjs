import test from 'node:test';
import assert from 'node:assert/strict';
import { createComposioBridge } from '../apps/matrix-api/composio-bridge.mjs';

function fakeSdkFactory(state) {
  return class FakeComposio {
    constructor(config) {
      state.apiKey = config.apiKey;
      this.sessions = {
        create: async (userId, config) => {
          state.userId = userId;
          state.config = config;
          return {
            sessionId: 'session_test_123',
            mcp: { url: 'https://mcp.example.invalid/session', headers: { 'x-api-key': 'must-not-leak' } },
            executeMeta: async (slug, args) => {
              state.metaCall = { slug, args };
              return { resultType: 'completed', data: { tools: [{ slug: 'GITHUB_LIST_REPOS' }] }, logId: 'log-1' };
            },
            execute: async (slug, args) => {
              state.toolCall = { slug, args };
              return { resultType: 'completed', data: { items: [] }, logId: 'log-2' };
            },
          };
        },
      };
    }
  };
}

test('Composio bridge creates a founder-scoped read-only session without leaking MCP credentials', async () => {
  const state = {};
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: fakeSdkFactory(state) });
  assert.equal(bridge.status().configured, true);
  const initialized = await bridge.initialize();
  assert.equal(initialized.sessionId, 'session_test_123');
  assert.equal(initialized.mcpSession, true);
  assert.equal(JSON.stringify(initialized).includes('must-not-leak'), false);
  assert.equal(JSON.stringify(initialized).includes('mcp.example.invalid'), false);
  assert.equal(state.apiKey, 'test-secret');
  assert.equal(state.userId, 'radarmatrix-founder');
  assert.deepEqual(state.config.toolkits, ['github', 'gmail', 'cloudflare']);
  assert.deepEqual(state.config.tags.enabled, ['readOnlyHint']);
  assert.equal(state.config.mcp, true);
});

test('Composio bridge discovers and executes tools through the same scoped session', async () => {
  const state = {};
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: fakeSdkFactory(state) });
  const found = await bridge.search('List repositories in my connected GitHub account');
  assert.equal(found.resultType, 'completed');
  assert.equal(state.metaCall.slug, 'COMPOSIO_SEARCH_TOOLS');
  const executed = await bridge.execute('GITHUB_LIST_REPOS', { owner: 'stayAKTiV' });
  assert.equal(executed.resultType, 'completed');
  assert.deepEqual(state.toolCall, { slug: 'GITHUB_LIST_REPOS', args: { owner: 'stayAKTiV' } });
});

test('Composio bridge prepares explicit account connections and reports status without exposing account IDs', async () => {
  const state = {};
  const Fake = fakeSdkFactory(state);
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: class extends Fake {
    constructor(config) {
      super(config);
      const originalCreate = this.sessions.create;
      this.sessions.create = async (userId, config) => {
        const session = await originalCreate(userId, config);
        session.toolkits = async () => ({ items: [
          { slug: 'github', name: 'GitHub', connection: { isActive: true, connectedAccount: { id: 'ca_private', status: 'ACTIVE' } } },
          { slug: 'gmail', name: 'Gmail', connection: { isActive: false } },
          { slug: 'slack', name: 'Slack', connection: { isActive: true } },
        ] });
        session.executeMeta = async (slug, args) => { state.connectionCall = { slug, args }; return { resultType: 'completed', data: { status: 'success', redirect_url: 'https://connect.example.invalid/link' } }; };
        return session;
      };
    }
  } });
  const connection = await bridge.connect(['github', 'gmail']);
  assert.equal(state.connectionCall.slug, 'COMPOSIO_MANAGE_CONNECTIONS');
  assert.deepEqual(state.connectionCall.args, { toolkits: ['github', 'gmail'] });
  assert.equal(connection.data.status, 'success');
  const statuses = await bridge.connections();
  assert.deepEqual(statuses.toolkits.map((item) => item.slug), ['github', 'gmail']);
  assert.equal(JSON.stringify(statuses).includes('ca_private'), false);
  await assert.rejects(() => bridge.connect(['slack']), (error) => error.code === 'INVALID_COMPOSIO_TOOLKITS');
});

test('Composio bridge fails closed when the API key is absent', async () => {
  const bridge = createComposioBridge({ env: {} });
  assert.equal(bridge.status().configured, false);
  await assert.rejects(() => bridge.initialize(), (error) => error.code === 'COMPOSIO_NOT_CONFIGURED' && error.status === 503);
});

test('Composio bridge rejects toolkits outside the explicit allowlist', async () => {
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: fakeSdkFactory({}) });
  await assert.rejects(() => bridge.execute('SLACK_SEND_MESSAGE', {}), (error) => error.code === 'COMPOSIO_TOOLKIT_BLOCKED' && error.status === 403);
});
