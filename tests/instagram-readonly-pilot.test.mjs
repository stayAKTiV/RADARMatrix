import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createInstagramReadonlyPilot, READ_ONLY_SCOPES } =
  require('../apps/mcp-server/src/integrations/instagram-readonly-pilot.cjs');

function fixture({ username = 'remradar' } = {}) {
  const states = new Map();
  const saved = [];
  const stateStore = {
    async put(record) { states.set(record.key, record); },
    async consume({ key, now }) {
      const record = states.get(key);
      states.delete(key);
      if (!record || record.expiresAt <= now) return null;
      return record;
    },
  };
  const tokenVault = {
    async saveEncrypted(record) { saved.push(record); },
    async getDecrypted() { return saved[0] || null; },
  };
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), init });
    if (url.hostname === 'api.instagram.com') {
      return response({ data: [{
        access_token: 'short-token',
        user_id: 'ig-123',
        permissions: ['instagram_business_basic'],
      }] });
    }
    if (url.pathname.endsWith('/access_token')) {
      return response({ access_token: 'long-token', token_type: 'bearer', expires_in: 5184000 });
    }
    if (url.pathname.endsWith('/me')) {
      return response({ user_id: 'ig-123', username });
    }
    throw new Error('Unexpected test URL: ' + url);
  };
  const env = {
    META_INSTAGRAM_APP_ID: 'test-app-id',
    META_INSTAGRAM_APP_SECRET: 'test-app-secret',
    META_INSTAGRAM_REDIRECT_URI: 'https://radarcharts.net/api/integrations/instagram/callback',
    META_INSTAGRAM_API_VERSION: 'v26.0',
  };
  let clock = 1_800_000_000_000;
  const pilot = createInstagramReadonlyPilot({
    env, stateStore, tokenVault, fetchImpl, now: () => clock,
  });
  return { pilot, states, saved, calls, setClock(value) { clock = value; } };
}

function response(payload, ok = true) {
  return { ok, async json() { return payload; } };
}

test('authorization requests only the read-only basic scope', async () => {
  const f = fixture();
  const started = await f.pilot.begin({ workspaceId: 'w_remradar', initiatedBy: 'founder' });
  const url = new URL(started.authorizationUrl);
  assert.equal(url.origin, 'https://www.instagram.com');
  assert.equal(url.pathname, '/oauth/authorize');
  assert.equal(url.searchParams.get('scope'), 'instagram_business_basic');
  assert.deepEqual(started.scopes, READ_ONLY_SCOPES);
  assert.equal(f.states.size, 1);
});

test('callback exchanges, verifies exact @remradar identity and stores observe-only token', async () => {
  const f = fixture();
  const started = await f.pilot.begin({ workspaceId: 'w_remradar', initiatedBy: 'founder' });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  const result = await f.pilot.completeAuthorization({ code: 'one-time-code#_', state });
  assert.equal(result.connected, true);
  assert.equal(result.mode, 'OBSERVE_ONLY');
  assert.equal(result.writesEnabled, false);
  assert.equal(result.account.username, 'remradar');
  assert.deepEqual(result.grantedScopes, ['instagram_business_basic']);
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].accessToken, 'long-token');
  assert.equal(f.saved[0].writesEnabled, false);
  await assert.rejects(
    () => f.pilot.completeAuthorization({ code: 'replay', state }),
    /STATE_INVALID_OR_EXPIRED/,
  );
});

test('wrong Instagram account is rejected and never persisted', async () => {
  const f = fixture({ username: 'someone_else' });
  const started = await f.pilot.begin({ workspaceId: 'w_remradar', initiatedBy: 'founder' });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  await assert.rejects(
    () => f.pilot.completeAuthorization({ code: 'one-time-code', state }),
    /ACCOUNT_MISMATCH/,
  );
  assert.equal(f.saved.length, 0);
});

test('connection verification confirms identity and observe-only invariant', async () => {
  const f = fixture();
  const started = await f.pilot.begin({ workspaceId: 'w_remradar', initiatedBy: 'founder' });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  await f.pilot.completeAuthorization({ code: 'one-time-code', state });
  const verified = await f.pilot.verifyConnection({ workspaceId: 'w_remradar' });
  assert.equal(verified.connected, true);
  assert.equal(verified.mode, 'OBSERVE_ONLY');
  assert.equal(verified.writesEnabled, false);
  assert.equal(verified.account.username, 'remradar');
});
