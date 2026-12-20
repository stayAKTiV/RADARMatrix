import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { createCloudflareAccessAuthenticator } from '../apps/brand-studio/cloudflare-access-auth.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'radar-access-key-1', use: 'sig', alg: 'RS256' };
const TEAM_DOMAIN = 'https://radarmatrix.cloudflareaccess.com';
const AUDIENCE = 'radarmatrix-control-centre-aud';

function makeToken(claimOverrides = {}, headerOverrides = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', kid: jwk.kid, ...headerOverrides });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    iss: TEAM_DOMAIN,
    aud: [AUDIENCE],
    sub: 'user-123',
    email: 'founder@radarcharts.net',
    exp: now + 300,
    nbf: now - 5,
    ...claimOverrides,
  });
  const signingInput = `${header}.${payload}`;
  const signature = signBytes('RSA-SHA256', Buffer.from(signingInput), privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

function makeRequest(token) {
  return { headers: token ? { 'cf-access-jwt-assertion': token } : {} };
}

function makeAuthenticator({ keys = [jwk], resolver, fetchImpl, now } = {}) {
  return createCloudflareAccessAuthenticator({
    teamDomain: TEAM_DOMAIN,
    audience: AUDIENCE,
    resolveAuthorization: resolver || (async () => ({ workspace_id: 'w_owner', permissions: ['projects:read'] })),
    fetchImpl: fetchImpl || (async () => ({ ok: true, json: async () => ({ keys }) })),
    now,
  });
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  async function check(name, fn) {
    try { await fn(); passed++; console.log(`  \u2713 ${name}`); }
    catch (error) { failed++; console.error(`  \u2717 ${name}: ${error.message}`); }
  }

  await check('valid Cloudflare Access JWT resolves trusted identity and server-side permissions', async () => {
    const authenticate = makeAuthenticator();
    const context = await authenticate(makeRequest(makeToken()));
    assert.deepEqual(context, {
      caller_id: 'user-123',
      workspace_id: 'w_owner',
      permissions: ['projects:read'],
      email: 'founder@radarcharts.net',
    });
  });

  await check('missing Access assertion is rejected', async () => {
    const authenticate = makeAuthenticator();
    await assert.rejects(() => authenticate(makeRequest(null)), /ACCESS_TOKEN_MISSING/);
  });

  await check('wrong issuer is rejected even with a valid signature', async () => {
    const authenticate = makeAuthenticator();
    await assert.rejects(() => authenticate(makeRequest(makeToken({ iss: 'https://attacker.cloudflareaccess.com' }))), /ACCESS_ISSUER_INVALID/);
  });

  await check('wrong application audience is rejected', async () => {
    const authenticate = makeAuthenticator();
    await assert.rejects(() => authenticate(makeRequest(makeToken({ aud: ['another-app'] }))), /ACCESS_AUDIENCE_INVALID/);
  });

  await check('expired and not-yet-valid assertions are rejected', async () => {
    const authenticate = makeAuthenticator();
    await assert.rejects(() => authenticate(makeRequest(makeToken({ exp: Math.floor(Date.now() / 1000) - 1 }))), /ACCESS_TOKEN_EXPIRED/);
    await assert.rejects(() => authenticate(makeRequest(makeToken({ nbf: Math.floor(Date.now() / 1000) + 120 }))), /ACCESS_TOKEN_NOT_YET_VALID/);
  });

  await check('non-RS256 algorithms are rejected', async () => {
    const authenticate = makeAuthenticator();
    await assert.rejects(() => authenticate(makeRequest(makeToken({}, { alg: 'none' }))), /ACCESS_ALGORITHM_UNSUPPORTED/);
  });

  await check('tampered JWT signature is rejected', async () => {
    const authenticate = makeAuthenticator();
    // Tamper a character in the MIDDLE of the signature segment. Flipping the
    // final base64url character is unreliable: it can change only padding bits
    // and decode to the same signature bytes (and a fixed literal replacement
    // is a no-op whenever the signature already ends in that character).
    const original = makeToken();
    const parts = original.split('.');
    const sig = parts[2];
    const index = Math.floor(sig.length / 2);
    const replacement = sig[index] === 'A' ? 'B' : 'A';
    parts[2] = sig.slice(0, index) + replacement + sig.slice(index + 1);
    const token = parts.join('.');
    assert.notEqual(token, original);
    await assert.rejects(() => authenticate(makeRequest(token)), /ACCESS_SIGNATURE_INVALID/);
  });

  await check('unknown signing key triggers one JWKS refresh before rejection', async () => {
    let calls = 0;
    const authenticate = makeAuthenticator({
      fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ keys: calls === 1 ? [] : [jwk] }) }; },
    });
    const context = await authenticate(makeRequest(makeToken()));
    assert.equal(context.caller_id, 'user-123');
    assert.equal(calls, 2);
  });

  await check('workspace and permissions are resolved by trusted server policy, not JWT custom claims', async () => {
    let observed;
    const authenticate = makeAuthenticator({
      resolver: async (identity) => {
        observed = identity;
        return { workspace_id: 'w_from_server_membership', permissions: [] };
      },
    });
    const context = await authenticate(makeRequest(makeToken({ workspace_id: 'w_attacker', permissions: ['*'] })));
    assert.equal(context.workspace_id, 'w_from_server_membership');
    assert.deepEqual(context.permissions, []);
    assert.equal(observed.claims.workspace_id, 'w_attacker');
  });

  await check('missing trusted authorization resolver fails closed', async () => {
    assert.throws(() => createCloudflareAccessAuthenticator({
      teamDomain: TEAM_DOMAIN, audience: AUDIENCE,
    }), /ACCESS_AUTHORIZATION_RESOLVER_REQUIRED/);
  });

  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  console.log(`\\nCloudflare Access authentication tests: ${result.passed} passed, ${result.failed} failed`);
  process.exit(result.failed > 0 ? 1 : 0);
}
