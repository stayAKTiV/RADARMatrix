import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(value) {
  const normalized = String(value || '').toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  if (!normalized || /[^A-Z2-7]/.test(normalized)) return Buffer.alloc(0);
  let buffer = 0;
  let bits = 0;
  const bytes = [];
  for (const character of normalized) {
    buffer = (buffer << 5) | BASE32.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function constantTimeTextEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isAuthConfigured({ totpSecret, sessionSecret }) {
  return decodeBase32(totpSecret).length >= 20
    && typeof sessionSecret === 'string'
    && Buffer.byteLength(sessionSecret) >= 32;
}

export function totpAt(secret, timestamp = Date.now()) {
  const key = decodeBase32(secret);
  if (key.length < 20) throw new Error('TOTP_SECRET_INVALID');
  const counter = BigInt(Math.floor(timestamp / 30_000));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const digest = createHmac('sha1', key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotp(code, secret, timestamp = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(String(code || '')) || decodeBase32(secret).length < 20) return false;
  let matched = false;
  for (let offset = -window; offset <= window; offset += 1) {
    const expected = totpAt(secret, timestamp + offset * 30_000);
    matched = constantTimeTextEqual(expected, code) || matched;
  }
  return matched;
}

export function createSessionToken(secret, timestamp = Date.now(), ttlMs = 12 * 60 * 60 * 1000) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new Error('SESSION_SECRET_INVALID');
  const issuedAt = Math.floor(timestamp / 1000);
  const expiresAt = Math.floor((timestamp + ttlMs) / 1000);
  const payload = `${issuedAt}.${expiresAt}.${randomBytes(18).toString('base64url')}`;
  const encoded = Buffer.from(payload).toString('base64url');
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifySessionToken(token, secret, timestamp = Date.now()) {
  if (typeof token !== 'string' || typeof secret !== 'string' || Buffer.byteLength(secret) < 32) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, suppliedSignature] = parts;
  const expectedSignature = createHmac('sha256', secret).update(encoded).digest('base64url');
  if (!constantTimeTextEqual(expectedSignature, suppliedSignature)) return false;
  try {
    const payload = Buffer.from(encoded, 'base64url').toString('utf8').split('.');
    if (payload.length !== 3) return false;
    const issuedAt = Number(payload[0]);
    const expiresAt = Number(payload[1]);
    const now = Math.floor(timestamp / 1000);
    return Number.isSafeInteger(issuedAt)
      && Number.isSafeInteger(expiresAt)
      && issuedAt <= now + 30
      && expiresAt > now
      && expiresAt - issuedAt <= 12 * 60 * 60 + 5;
  } catch {
    return false;
  }
}

export function sessionCookie(token, { secure = true, maxAge = 12 * 60 * 60 } = {}) {
  return `radarmatrix_session=${token}; HttpOnly; Secure${secure ? '' : ''}; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

export function clearSessionCookie({ secure = true } = {}) {
  return `radarmatrix_session=; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict; Path=/; Max-Age=0`;
}

export function sessionFromCookie(header = '') {
  const item = String(header).split(';').map((part) => part.trim()).find((part) => part.startsWith('radarmatrix_session='));
  return item ? item.slice('radarmatrix_session='.length) : '';
}
