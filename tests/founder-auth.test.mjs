import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createFounderAuthenticator, createFounderAuthenticatorFromEnv, hashAdminPasscode } from '../apps/matrix-api/founder-auth.mjs';

test('founder passcode creates a secure HttpOnly session cookie', async () => {
  const passcodeHash = await hashAdminPasscode('test-passcode-only');
  const auth = createFounderAuthenticator({
    passcodeHash,
    sessionSecret: randomBytes(32).toString('hex'),
    ownerEmail: 'founder@example.test',
  });
  const result = await auth.login('test-passcode-only', '127.0.0.1');
  assert.equal(result.ok, true);
  const cookie = auth.sessionCookie(result.token);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  const request = { headers: { cookie: cookie.split(';')[0] } };
  assert.equal(auth.authenticateConsole(request).email, 'founder@example.test');
  assert.equal(auth.authenticateConsole({ headers: { cookie: '' } }), null);
});

test('invalid passcode is rejected and rate-limited', async () => {
  const passcodeHash = await hashAdminPasscode('test-passcode-only');
  const auth = createFounderAuthenticator({ passcodeHash, sessionSecret: randomBytes(32).toString('hex') });
  for (let i = 0; i < 8; i += 1) {
    const result = await auth.login('wrong-passcode', 'test-client');
    assert.equal(result.code, 'INVALID_PASSCODE');
  }
  assert.equal((await auth.login('test-passcode-only', 'test-client')).code, 'LOGIN_RATE_LIMITED');
});

test('bearer API key accepts only the configured SHA-256 digest', async () => {
  const secret = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(secret).digest('hex');
  const auth = createFounderAuthenticator({
    passcodeHash: await hashAdminPasscode('test-passcode-only'),
    sessionSecret: randomBytes(32).toString('hex'),
    apiKeyHash: digest,
  });
  assert.equal(auth.apiKeyConfigured, true);
  assert.equal(auth.authenticateApiKey({ headers: { authorization: `Bearer ${secret}` } }), true);
  assert.equal(auth.authenticateApiKey({ headers: { authorization: 'Bearer incorrect' } }), false);
  assert.equal(auth.authenticateApiKey({ headers: {} }), false);
});

test('missing secrets fail closed', () => {
  const auth = createFounderAuthenticator({ passcodeHash: '', sessionSecret: '', apiKeyHash: '' });
  assert.equal(auth.configured, false);
  assert.equal(auth.apiKeyConfigured, false);
  assert.equal(auth.authenticateConsole({ headers: {} }), null);
  assert.equal(auth.authenticateApiKey({ headers: {} }), false);
});

test('Render plaintext secrets are converted to verifiers and removed from process env', async () => {
  const env = {
    RADARMATRIX_ADMIN_PASSCODE: 'a-fresh-private-passcode-2026',
    RADARMATRIX_API_KEY: `remRADARbyREMsince2019_${randomBytes(32).toString('base64url')}`,
    RADARMATRIX_SESSION_SECRET: randomBytes(48).toString('base64url'),
    RADARMATRIX_OWNER_EMAIL: 'founder@example.test',
  };
  const passcode = env.RADARMATRIX_ADMIN_PASSCODE;
  const apiKey = env.RADARMATRIX_API_KEY;
  const auth = await createFounderAuthenticatorFromEnv(env);
  assert.equal(Object.hasOwn(env, 'RADARMATRIX_ADMIN_PASSCODE'), false);
  assert.equal(Object.hasOwn(env, 'RADARMATRIX_API_KEY'), false);
  assert.equal(auth.configured, true);
  assert.equal(auth.apiKeyConfigured, true);
  const login = await auth.login(passcode, 'test-client');
  assert.equal(login.ok, true);
  assert.equal(auth.authenticateApiKey({ headers: { authorization: `Bearer ${apiKey}` } }), true);
});
