import { createPublicKey, verify as verifySignature } from 'node:crypto';

const ACCESS_ASSERTION_HEADER = 'cf-access-jwt-assertion';
const MAX_TOKEN_BYTES = 16 * 1024;
const DEFAULT_JWKS_TTL_MS = 5 * 60 * 1000;

function authError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function decodeSegment(segment) {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw authError('ACCESS_TOKEN_MALFORMED');
  }
}

function normalizeTeamDomain(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw authError('ACCESS_TEAM_DOMAIN_INVALID'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash
    || !parsed.hostname.endsWith('.cloudflareaccess.com')) {
    throw authError('ACCESS_TEAM_DOMAIN_INVALID');
  }
  return parsed.origin;
}

function readAssertion(request) {
  const token = request?.headers?.[ACCESS_ASSERTION_HEADER]
    || request?.headers?.['Cf-Access-Jwt-Assertion'];
  if (typeof token !== 'string' || !token.trim()) throw authError('ACCESS_TOKEN_MISSING');
  if (Buffer.byteLength(token, 'utf8') > MAX_TOKEN_BYTES) throw authError('ACCESS_TOKEN_TOO_LARGE');
  return token.trim();
}

export function createCloudflareAccessAuthenticator({
  teamDomain,
  audience,
  resolveAuthorization,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  jwksTtlMs = DEFAULT_JWKS_TTL_MS,
} = {}) {
  const issuer = normalizeTeamDomain(teamDomain || '');
  if (typeof audience !== 'string' || !audience.trim()) throw authError('ACCESS_AUDIENCE_REQUIRED');
  if (typeof resolveAuthorization !== 'function') throw authError('ACCESS_AUTHORIZATION_RESOLVER_REQUIRED');
  if (typeof fetchImpl !== 'function') throw authError('ACCESS_JWKS_FETCH_UNAVAILABLE');

  const jwksUrl = new URL('/cdn-cgi/access/certs', issuer).toString();
  let cachedKeys = null;
  let cacheExpiresAt = 0;

  async function loadKeys({ force = false } = {}) {
    if (!force && cachedKeys && now() < cacheExpiresAt) return cachedKeys;
    let response;
    try {
      response = await fetchImpl(jwksUrl, { headers: { accept: 'application/json' } });
    } catch {
      throw authError('ACCESS_JWKS_UNAVAILABLE');
    }
    if (!response?.ok) throw authError('ACCESS_JWKS_UNAVAILABLE');
    let body;
    try { body = await response.json(); } catch { throw authError('ACCESS_JWKS_INVALID'); }
    if (!body || !Array.isArray(body.keys)) throw authError('ACCESS_JWKS_INVALID');
    cachedKeys = body.keys.filter((key) => key && key.kty === 'RSA' && key.use === 'sig' && key.alg === 'RS256' && typeof key.kid === 'string');
    cacheExpiresAt = now() + Math.max(1000, jwksTtlMs);
    return cachedKeys;
  }

  return async function authenticateCloudflareAccess(request) {
    const token = readAssertion(request);
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) throw authError('ACCESS_TOKEN_MALFORMED');
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeSegment(encodedHeader);
    const claims = decodeSegment(encodedPayload);
    if (header.alg !== 'RS256') throw authError('ACCESS_ALGORITHM_UNSUPPORTED');
    if (typeof header.kid !== 'string' || !header.kid) throw authError('ACCESS_KEY_ID_MISSING');

    let keys = await loadKeys();
    let jwk = keys.find((key) => key.kid === header.kid);
    if (!jwk) {
      keys = await loadKeys({ force: true });
      jwk = keys.find((key) => key.kid === header.kid);
    }
    if (!jwk) throw authError('ACCESS_SIGNING_KEY_UNKNOWN');

    let validSignature = false;
    try {
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
      validSignature = verifySignature(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        publicKey,
        Buffer.from(encodedSignature, 'base64url'),
      );
    } catch {
      throw authError('ACCESS_SIGNATURE_INVALID');
    }
    if (!validSignature) throw authError('ACCESS_SIGNATURE_INVALID');

    if (claims.iss !== issuer) throw authError('ACCESS_ISSUER_INVALID');
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(audience)) throw authError('ACCESS_AUDIENCE_INVALID');
    const currentTime = Math.floor(now() / 1000);
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= currentTime) {
      throw authError('ACCESS_TOKEN_EXPIRED');
    }
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > currentTime)) {
      throw authError('ACCESS_TOKEN_NOT_YET_VALID');
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    const subject = typeof claims.sub === 'string' && claims.sub.trim() ? claims.sub.trim() : email;
    if (!subject || !email) throw authError('ACCESS_IDENTITY_CLAIMS_MISSING');

    let authorization;
    try {
      authorization = await resolveAuthorization({
        subject,
        email,
        groups: Array.isArray(claims.groups) ? claims.groups.filter((group) => typeof group === 'string') : [],
        claims,
      });
    } catch {
      throw authError('ACCESS_AUTHORIZATION_UNAVAILABLE');
    }
    if (!authorization || typeof authorization.workspace_id !== 'string' || !authorization.workspace_id.trim()
      || !Array.isArray(authorization.permissions)) {
      throw authError('ACCESS_AUTHORIZATION_UNAVAILABLE');
    }

    return {
      caller_id: subject,
      workspace_id: authorization.workspace_id,
      permissions: authorization.permissions.filter((permission) => typeof permission === 'string'),
      email,
    };
  };
}

export function createConfiguredCloudflareProjectAuthenticator({
  env = process.env,
  workspaceId,
  fetchImpl = globalThis.fetch,
} = {}) {
  const teamDomain = env.RADARMATRIX_ACCESS_TEAM_DOMAIN;
  const audience = env.RADARMATRIX_ACCESS_AUD;
  if (!teamDomain || !audience) return null;
  const allowedEmails = new Set(
    String(env.RADARMATRIX_ACCESS_ALLOWED_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!workspaceId || !String(workspaceId).trim()) return null;

  return createCloudflareAccessAuthenticator({
    teamDomain,
    audience,
    fetchImpl,
    resolveAuthorization: async ({ email }) => ({
      workspace_id: workspaceId,
      permissions: allowedEmails.has(email) ? ['projects:read'] : [],
    }),
  });
}
