'use strict';

/**
 * Instagram Business Login — RADARCharts @remradar read-only pilot.
 *
 * This module deliberately has no default persistence adapter. The caller
 * must provide a one-time state store and an encrypted token vault.
 * It requests exactly instagram_business_basic and rejects any account
 * whose verified username is not remradar.
 */
const crypto = require('node:crypto');

const READ_ONLY_SCOPES = Object.freeze(['instagram_business_basic']);
const AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const CODE_EXCHANGE_URL = 'https://api.instagram.com/oauth/access_token';
const GRAPH_BASE_URL = 'https://graph.instagram.com';

function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('INSTAGRAM_CONFIG_MISSING:' + name);
  }
  return value.trim();
}

function normalizePermissions(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') return value.split(/[,\s]+/).filter(Boolean);
  return [];
}

function unwrapAccount(payload) {
  if (Array.isArray(payload?.data)) {
    if (payload.data.length !== 1) throw new Error('INSTAGRAM_TOKEN_RESPONSE_AMBIGUOUS');
    return payload.data[0];
  }
  return payload;
}

async function readJson(response, label) {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code = body?.error?.type || body?.error?.code || 'PROVIDER_ERROR';
    throw new Error(label + ':' + String(code));
  }
  if (!body || typeof body !== 'object') throw new Error(label + ':INVALID_JSON');
  return body;
}

function createInstagramReadonlyPilot({
  env = process.env,
  stateStore,
  tokenVault,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  expectedUsername = 'remradar',
} = {}) {
  if (!stateStore || typeof stateStore.put !== 'function' || typeof stateStore.consume !== 'function') {
    throw new Error('INSTAGRAM_STATE_STORE_REQUIRED');
  }
  if (!tokenVault || typeof tokenVault.saveEncrypted !== 'function' ||
      typeof tokenVault.getDecrypted !== 'function') {
    throw new Error('INSTAGRAM_ENCRYPTED_TOKEN_VAULT_REQUIRED');
  }
  if (typeof fetchImpl !== 'function') throw new Error('INSTAGRAM_FETCH_REQUIRED');

  const appId = () => required(env.META_INSTAGRAM_APP_ID, 'META_INSTAGRAM_APP_ID');
  const appSecret = () => required(env.META_INSTAGRAM_APP_SECRET, 'META_INSTAGRAM_APP_SECRET');
  const redirectUri = () => required(env.META_INSTAGRAM_REDIRECT_URI, 'META_INSTAGRAM_REDIRECT_URI');
  const apiVersion = () => required(env.META_INSTAGRAM_API_VERSION || 'v26.0', 'META_INSTAGRAM_API_VERSION');

  async function begin({ workspaceId, initiatedBy } = {}) {
    if (!workspaceId || !initiatedBy) throw new Error('INSTAGRAM_INITIATOR_CONTEXT_REQUIRED');
    const state = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now() + 10 * 60 * 1000;
    await stateStore.put({
      key: state,
      value: { workspaceId, initiatedBy, accountAlias: 'remradar', scopes: READ_ONLY_SCOPES },
      expiresAt,
      oneTime: true,
    });

    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', appId());
    url.searchParams.set('redirect_uri', redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', READ_ONLY_SCOPES.join(','));
    url.searchParams.set('state', state);
    return { authorizationUrl: url.toString(), stateExpiresAt: new Date(expiresAt).toISOString(), scopes: [...READ_ONLY_SCOPES] };
  }

  async function exchangeCode(code) {
    const form = new URLSearchParams({
      client_id: appId(),
      client_secret: appSecret(),
      grant_type: 'authorization_code',
      redirect_uri: redirectUri(),
      code,
    });
    const response = await fetchImpl(CODE_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      redirect: 'error',
    });
    const payload = unwrapAccount(await readJson(response, 'INSTAGRAM_CODE_EXCHANGE_FAILED'));
    if (!payload?.access_token || !payload?.user_id) throw new Error('INSTAGRAM_CODE_EXCHANGE_INCOMPLETE');
    return payload;
  }

  async function exchangeLongLived(shortLivedToken) {
    const url = new URL(GRAPH_BASE_URL + '/access_token');
    url.searchParams.set('grant_type', 'ig_exchange_token');
    url.searchParams.set('client_secret', appSecret());
    url.searchParams.set('access_token', shortLivedToken);
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error' });
    const payload = await readJson(response, 'INSTAGRAM_LONG_LIVED_EXCHANGE_FAILED');
    if (!payload.access_token || !Number.isFinite(Number(payload.expires_in))) {
      throw new Error('INSTAGRAM_LONG_LIVED_EXCHANGE_INCOMPLETE');
    }
    return payload;
  }

  async function fetchIdentity(accessToken) {
    const url = new URL(GRAPH_BASE_URL + '/' + apiVersion() + '/me');
    url.searchParams.set('fields', 'user_id,username');
    url.searchParams.set('access_token', accessToken);
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error' });
    const payload = await readJson(response, 'INSTAGRAM_IDENTITY_CHECK_FAILED');
    const identity = Array.isArray(payload.data) ? payload.data[0] : payload;
    if (!identity?.user_id || !identity?.username) throw new Error('INSTAGRAM_IDENTITY_RESPONSE_INCOMPLETE');
    return { userId: String(identity.user_id), username: String(identity.username).replace(/^@/, '').toLowerCase() };
  }

  async function completeAuthorization({ code, state, providerError } = {}) {
    if (providerError) throw new Error('INSTAGRAM_USER_DECLINED_OR_PROVIDER_ERROR');
    if (!code || !state) throw new Error('INSTAGRAM_CALLBACK_PARAMETERS_MISSING');

    // consume() must be atomic and one-time; state is never accepted twice.
    const stateRecord = await stateStore.consume({ key: state, now: now() });
    if (!stateRecord?.value || stateRecord.expiresAt <= now()) throw new Error('INSTAGRAM_OAUTH_STATE_INVALID_OR_EXPIRED');

    const shortLived = await exchangeCode(String(code).replace(/#_$/, ''));
    const granted = normalizePermissions(shortLived.permissions || shortLived.scope);
    const missing = READ_ONLY_SCOPES.filter(scope => !granted.includes(scope));
    if (missing.length) throw new Error('INSTAGRAM_REQUIRED_READ_SCOPE_NOT_GRANTED');

    const longLived = await exchangeLongLived(shortLived.access_token);
    const identity = await fetchIdentity(longLived.access_token);
    if (identity.username !== expectedUsername.toLowerCase()) {
      throw new Error('INSTAGRAM_ACCOUNT_MISMATCH_EXPECTED_' + expectedUsername.toLowerCase());
    }
    if (String(shortLived.user_id) !== identity.userId) {
      throw new Error('INSTAGRAM_IDENTITY_MISMATCH');
    }

    const expiresAt = new Date(now() + Number(longLived.expires_in) * 1000).toISOString();
    await tokenVault.saveEncrypted({
      workspaceId: stateRecord.value.workspaceId,
      provider: 'meta_instagram_login',
      accountAlias: 'remradar',
      accountId: identity.userId,
      username: identity.username,
      accessToken: longLived.access_token,
      tokenType: longLived.token_type || 'bearer',
      grantedScopes: granted,
      expiresAt,
      mode: 'OBSERVE_ONLY',
      writesEnabled: false,
    });

    return {
      connected: true,
      mode: 'OBSERVE_ONLY',
      writesEnabled: false,
      account: { alias: 'remradar', username: identity.username, id: identity.userId },
      grantedScopes: granted,
      expiresAt,
      tokenPersistedEncrypted: true,
    };
  }

  async function verifyConnection({ workspaceId } = {}) {
    if (!workspaceId) throw new Error('INSTAGRAM_WORKSPACE_REQUIRED');
    const record = await tokenVault.getDecrypted({
      workspaceId,
      provider: 'meta_instagram_login',
      accountAlias: 'remradar',
    });
    if (!record?.accessToken) throw new Error('INSTAGRAM_NOT_CONNECTED');
    if (record.mode !== 'OBSERVE_ONLY' || record.writesEnabled !== false) {
      throw new Error('INSTAGRAM_PILOT_MODE_INVARIANT_BROKEN');
    }
    const identity = await fetchIdentity(record.accessToken);
    if (identity.username !== expectedUsername.toLowerCase() || identity.userId !== String(record.accountId)) {
      throw new Error('INSTAGRAM_STORED_IDENTITY_MISMATCH');
    }
    return {
      connected: true,
      mode: 'OBSERVE_ONLY',
      writesEnabled: false,
      account: { alias: 'remradar', username: identity.username, id: identity.userId },
      grantedScopes: [...(record.grantedScopes || [])],
      expiresAt: record.expiresAt,
      verifiedAt: new Date(now()).toISOString(),
    };
  }

  return Object.freeze({ begin, completeAuthorization, verifyConnection });
}

module.exports = {
  createInstagramReadonlyPilot,
  READ_ONLY_SCOPES,
  AUTHORIZE_URL,
  CODE_EXCHANGE_URL,
  GRAPH_BASE_URL,
};
