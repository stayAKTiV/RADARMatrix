import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { createCloudflareAccessAuthenticator } from '../apps/matrix-api/cloudflare-access-auth.mjs';

const issuer = 'https://radarmatrix.cloudflareaccess.com';
const audience = '15a022568fabe54f423f5d59052d842932aedfa7e11610811e39737dd2fc23d3';
const email = 'mailradarcharts@gmail.com';
const now = 1_800_000_000_000;
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' };

function token(overrides = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-key' })).toString('base64url');
  const claims = {
    iss: issuer,
    aud: [audience],
    email,
    iat: Math.floor(now / 1000) - 5,
    nbf: Math.floor(now / 1000) - 5,
    exp: Math.floor(now / 1000) + 300,
    ...overrides,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(privateKey).toString('base64url')}`;
}

const auth = createCloudflareAccessAuthenticator({
  teamDomain: issuer,
  audience,
  allowedEmail: email,
  now: () => now,
  fetchImpl: async (url) => {
    assert.equal(url, `${issuer}/cdn-cgi/access/certs`);
    return { ok: true, json: async () => ({ keys: [jwk] }) };
  },
});
assert.equal(auth.configured, true);
assert.deepEqual(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token() } }), {
  email, issuer, expiresAt: Math.floor(now / 1000) + 300,
});
assert.equal(await auth.authenticate({ headers: {} }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token({ email: 'other@example.com' }) } }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token({ aud: ['wrong-audience'] }) } }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token({ iss: 'https://wrong.cloudflareaccess.com' }) } }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token({ exp: Math.floor(now / 1000) - 1 }) } }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': token({ nbf: Math.floor(now / 1000) + 120 }) } }), null);
assert.equal(await auth.authenticate({ headers: { 'cf-access-jwt-assertion': 'not.a.jwt' } }), null);

const unconfigured = createCloudflareAccessAuthenticator({ teamDomain: 'bad', audience: 'bad', allowedEmail: email });
assert.equal(unconfigured.configured, false);
assert.equal(await unconfigured.authenticate({ headers: { 'cf-access-jwt-assertion': token() } }), null);
console.log('Cloudflare Access authentication tests passed.');
