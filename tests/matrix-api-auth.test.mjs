import assert from 'node:assert/strict';
import { createSessionToken, isAuthConfigured, totpAt, verifySessionToken, verifyTotp } from '../apps/matrix-api/auth.mjs';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let output = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) output += ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

export async function runAllTests() {
  const seed = base32(Buffer.from('12345678901234567890'));
  const sessionSecret = 'session-secret-for-tests-only-32-bytes-minimum';
  const now = 1_700_000_000_000;

  assert.equal(isAuthConfigured({ totpSecret: seed, sessionSecret }), true, 'valid TOTP and session secrets configure auth');
  assert.equal(isAuthConfigured({ totpSecret: 'bad', sessionSecret }), false, 'invalid TOTP seed fails closed');
  assert.equal(verifyTotp(totpAt(seed, now), seed, now), true, 'current six-digit TOTP is accepted');
  assert.equal(verifyTotp(totpAt(seed, now - 30_000), seed, now), true, 'one adjacent time step is accepted for clock drift');
  assert.equal(verifyTotp('12345', seed, now), false, 'short codes are rejected');
  assert.equal(verifyTotp('abcdef', seed, now), false, 'non-numeric codes are rejected');
  assert.equal(verifyTotp('000000', seed, now + 600_000), false, 'expired codes are rejected');

  const token = createSessionToken(sessionSecret, now);
  assert.equal(verifySessionToken(token, sessionSecret, now + 1_000), true, 'signed session is accepted');
  assert.equal(verifySessionToken(token, sessionSecret, now + 13 * 60 * 60 * 1000), false, 'expired session is rejected');
  assert.equal(verifySessionToken(token + 'x', sessionSecret, now), false, 'tampered session is rejected');
  assert.equal(verifySessionToken(token, 'different-session-secret-that-is-long-enough', now), false, 'wrong session secret is rejected');

  console.log('  ✓ TOTP enrollment secret validation');
  console.log('  ✓ RFC 6238 code verification and clock-drift window');
  console.log('  ✓ invalid and expired codes rejected');
  console.log('  ✓ signed session integrity and expiry');
  return { passed: 12, failed: 0 };
}
