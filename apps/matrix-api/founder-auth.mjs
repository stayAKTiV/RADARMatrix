import {
  createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = 'radarmatrix_admin_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function hashAdminPasscode(passcode, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(String(passcode), salt, 64);
  return `scrypt$${salt}$${Buffer.from(derived).toString('hex')}`;
}

async function verifyPasscode(passcode, encoded) {
  const [scheme, salt, expectedHex] = String(encoded || '').split('$');
  if (scheme !== 'scrypt' || !/^[a-f0-9]{32,128}$/i.test(salt || '') || !/^[a-f0-9]{128}$/i.test(expectedHex || '')) return false;
  const actual = Buffer.from(await scrypt(String(passcode), salt, 64));
  return safeEqual(actual.toString('hex'), expectedHex);
}

function parseCookies(header = '') {
  return Object.fromEntries(String(header).split(';').map((part) => {
    const index = part.indexOf('=');
    return index < 0 ? ['', ''] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function sessionToken(ownerEmail, secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    sub: ownerEmail || 'founder',
    exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySession(token, secret, now = Date.now()) {
  if (!secret || typeof token !== 'string' || token.length > 2048) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return null;
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!claims.sub || !Number.isFinite(claims.exp) || claims.exp <= Math.floor(now / 1000)) return null;
    return { email: claims.sub, expiresAt: claims.exp };
  } catch {
    return null;
  }
}

export async function createFounderAuthenticatorFromEnv(env = process.env) {
  const passcode = env.RADARMATRIX_ADMIN_PASSCODE || '';
  const apiKey = env.RADARMATRIX_API_KEY || '';
  if (passcode && passcode.length < 16) throw new Error('RADARMATRIX_ADMIN_PASSCODE must be at least 16 characters.');
  if (apiKey && (!apiKey.startsWith('remRADARbyREMsince2019_') || apiKey.length < 64)) {
    throw new Error('RADARMATRIX_API_KEY must use the remRADARbyREMsince2019_ prefix and a long random suffix.');
  }
  const passcodeHash = env.RADARMATRIX_ADMIN_PASSCODE_HASH
    || (passcode ? await hashAdminPasscode(passcode) : '');
  const apiKeyHash = env.RADARMATRIX_API_KEY_SHA256
    || (apiKey ? createHash('sha256').update(apiKey).digest('hex') : '');
  const sessionSecret = env.RADARMATRIX_SESSION_SECRET || '';
  const ownerEmail = env.RADARMATRIX_OWNER_EMAIL || '';

  // Remove raw credentials from the running Node process after deriving
  // their verifiers. Render remains the protected secret store of record.
  delete env.RADARMATRIX_ADMIN_PASSCODE;
  delete env.RADARMATRIX_API_KEY;

  return createFounderAuthenticator({ passcodeHash, sessionSecret, apiKeyHash, ownerEmail });
}

export function createFounderAuthenticator({
  passcodeHash = process.env.RADARMATRIX_ADMIN_PASSCODE_HASH,
  sessionSecret = process.env.RADARMATRIX_SESSION_SECRET,
  apiKeyHash = process.env.RADARMATRIX_API_KEY_SHA256,
  ownerEmail = process.env.RADARMATRIX_OWNER_EMAIL || '',
  now = () => Date.now(),
} = {}) {
  const configured = Boolean(passcodeHash && sessionSecret && sessionSecret.length >= 32);
  const apiKeyConfigured = /^[a-f0-9]{64}$/i.test(String(apiKeyHash || ''));
  const attempts = new Map();

  async function login(passcode, ip = 'unknown') {
    const timestamp = now();
    const state = attempts.get(ip) || { count: 0, resetAt: timestamp + LOGIN_WINDOW_MS };
    if (timestamp > state.resetAt) { state.count = 0; state.resetAt = timestamp + LOGIN_WINDOW_MS; }
    if (state.count >= LOGIN_MAX_ATTEMPTS) return { ok: false, code: 'LOGIN_RATE_LIMITED' };
    state.count += 1;
    attempts.set(ip, state);
    if (!configured || typeof passcode !== 'string' || passcode.length > 256) return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
    const ok = await verifyPasscode(passcode, passcodeHash);
    if (!ok) return { ok: false, code: 'INVALID_PASSCODE' };
    attempts.delete(ip);
    return { ok: true, token: sessionToken(ownerEmail, sessionSecret, timestamp) };
  }

  function authenticateConsole(request) {
    const token = parseCookies(request?.headers?.cookie)[SESSION_COOKIE];
    return verifySession(token, sessionSecret, now());
  }

  function authenticateApiKey(request) {
    const header = request?.headers?.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!apiKeyConfigured || !match || match[1].length > 512) return false;
    const suppliedHash = createHash('sha256').update(match[1]).digest('hex');
    return safeEqual(suppliedHash, String(apiKeyHash).toLowerCase());
  }

  function sessionCookie(token) {
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
  }

  function clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  }

  return {
    configured,
    apiKeyConfigured,
    login,
    authenticateConsole,
    authenticateApiKey,
    sessionCookie,
    clearSessionCookie,
  };
}

export const founderAuthConstants = { SESSION_COOKIE, SESSION_TTL_SECONDS, LOGIN_WINDOW_MS, LOGIN_MAX_ATTEMPTS };
