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
            authorize: async (toolkit) => ({ redirectUrl: `https://connect.example.invalid/${toolkit}` }),
            toolkits: async () => ({ items: [
              { slug: 'github', name: 'GitHub', connection: { isActive: true, connectedAccount: { id: 'secret-id', status: 'ACTIVE' } } },
              { slug: 'gmail', name: 'Gmail', connection: { isActive: false } },
              { slug: 'cloudflare', name: 'Cloudflare', connection: { isActive: false } },
            ] }),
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

test('Composio bridge creates a founder-scoped read-only session without exposing credentials', async () => {
  const state = {};
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: fakeSdkFactory(state) });
  assert.equal(bridge.status().configured, true);
  const initialized = await bridge.initialize();
  assert.equal(initialized.sessionId, 'session_test_123');
  assert.equal(initialized.sessionMode, 'native_sdk');
  assert.equal(state.apiKey, 'test-secret');
  assert.equal(state.userId, 'radarmatrix-founder');
  assert.deepEqual(state.config.toolkits, ['github', 'gmail', 'cloudflare']);
  assert.deepEqual(state.config.tags.enabled, ['readOnlyHint']);
  assert.equal(state.config.mcp, undefined);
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

test('Composio bridge creates a scoped authorization link and reports connection state without account IDs', async () => {
  const state = {};
  const bridge = createComposioBridge({ env: { COMPOSIO_API_KEY: 'test-secret' }, ComposioClass: fakeSdkFactory(state) });
  const connection = await bridge.connect('github');
  assert.deepEqual(connection, { toolkit: 'github', redirectUrl: 'https://connect.example.invalid/github' });
  const statuses = await bridge.connections();
  assert.deepEqual(statuses.toolkits.map((item) => [item.slug, item.connected]), [['github', true], ['gmail', false], ['cloudflare', false]]);
  assert.equal(JSON.stringify(statuses).includes('secret-id'), false);
  await assert.rejects(() => bridge.connect('slack'), (error) => error.code === 'INVALID_COMPOSIO_TOOLKIT');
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
