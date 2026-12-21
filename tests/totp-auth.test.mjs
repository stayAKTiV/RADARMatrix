import assert from 'node:assert/strict';
import { createTotpAuthenticator } from '../apps/matrix-api/totp-auth.mjs';

// RFC 6238 SHA-1 test secret ("12345678901234567890"), at Unix time 59s.
let clock = 59000;
const auth = createTotpAuthenticator({
  secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  sessionSecret: 'matrix-session-secret-for-unit-tests-only-123456',
  setupToken: 'setup-token-for-tests',
  now: () => clock,
});
assert.equal(auth.configured, true);
assert.equal(auth.verifyCode('287082'), true);
assert.equal(auth.verifyCode('000000'), false);
const token = auth.createSession('287082');
assert.ok(token);
const cookie = auth.cookie(token).split(';')[0];
assert.equal(auth.authenticate({ headers: { cookie } }), true);
assert.equal(auth.authenticate({ headers: {} }), false);
const enrollment = auth.enrollment({ headers: { 'x-radarmatrix-setup-token': 'setup-token-for-tests' } });
assert.equal(enrollment.secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
assert.match(enrollment.uri, /^otpauth:\/\/totp\//);
assert.equal(auth.enrollment({ headers: { 'x-radarmatrix-setup-token': 'wrong' } }), null);
clock = 9 * 60 * 60 * 1000;
assert.equal(auth.authenticate({ headers: { cookie } }), false);
console.log('TOTP authentication tests passed.');
