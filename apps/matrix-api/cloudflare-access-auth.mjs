import { createPublicKey, verify as verifySignature } from 'node:crypto';

function decodePart(value) {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && a.length > 0 && (awaitlessTimingSafeEqual(a, b));
}

function awaitlessTimingSafeEqual(a, b) {
  // crypto.timingSafeEqual is imported lazily to keep this module dependency-free.
  return timingSafeEqual(a, b);
}

import { timingSafeEqual } from 'node:crypto';

export function createCloudflareAccessAuthenticator({
  teamDomain,
  audience,
  allowedEmail,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  cacheTtlMs = 60 * 60 * 1000,
} = {}) {
  const issuer = String(teamDomain || '').replace(/\/$/, '');
  const expectedAudience = String(audience || '').trim();
  const expectedEmail = String(allowedEmail || '').trim().toLowerCase();
  const configured = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/i.test(issuer)
    && /^[a-f0-9]{64}$/i.test(expectedAudience)
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail)
    && typeof fetchImpl === 'function';

  let keySet = null;
  let keySetExpiresAt = 0;
  let keySetPromise = null;

  async function loadKeys(force = false) {
    if (!configured) throw new Error('ACCESS_AUTH_NOT_CONFIGURED');
    if (!force && keySet && now() < keySetExpiresAt) return keySet;
    if (!force && keySetPromise) return keySetPromise;
    keySetPromise = (async () => {
      const response = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('ACCESS_JWKS_UNAVAILABLE');
      const body = await response.json();
      if (!Array.isArray(body.keys) || body.keys.length === 0) throw new Error('ACCESS_JWKS_INVALID');
      keySet = body.keys;
      keySetExpiresAt = now() + cacheTtlMs;
      return keySet;
    })();
    try {
      return await keySetPromise;
    } finally {
      keySetPromise = null;
    }
  }

  async function authenticate(request) {
    if (!configured) return null;
    const token = request?.headers?.['cf-access-jwt-assertion'];
    if (typeof token !== 'string' || token.length > 16384) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    try {
      const header = decodePart(parts[0]);
      const claims = decodePart(parts[1]);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
      if (claims.iss !== issuer) return null;
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!audiences.includes(expectedAudience)) return null;
      if (String(claims.email || '').trim().toLowerCase() !== expectedEmail) return null;
      const currentSeconds = Math.floor(now() / 1000);
      if (!Number.isFinite(claims.exp) || claims.exp <= currentSeconds) return null;
      if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > currentSeconds + 60)) return null;
      if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > currentSeconds + 60)) return null;

      let keys = await loadKeys();
      let jwk = keys.find((key) => key.kid === header.kid && key.kty === 'RSA' && key.use !== 'enc');
      if (!jwk) {
        keys = await loadKeys(true);
        jwk = keys.find((key) => key.kid === header.kid && key.kty === 'RSA' && key.use !== 'enc');
      }
      if (!jwk) return null;

      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
      const signature = Buffer.from(parts[2], 'base64url');
      if (!verifySignature('RSA-SHA256', signed, publicKey, signature)) return null;
      return { email: expectedEmail, issuer, expiresAt: claims.exp };
    } catch {
      return null;
    }
  }

  return { configured, authenticate };
}
