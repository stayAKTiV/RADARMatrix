'use strict';

/**
 * RADARMatrix Source Fetcher (Data-Metrics Tutoring Engine — fetching step).
 *
 * Pulls the content of founder-fed URLs so the fetched material can be
 * ingested as sources and used in the tutoring cycle (learn -> tutor every
 * registered agent -> feed metrics back).
 *
 * Design rules (do not relax):
 *   1. READ-ONLY OUTWARD: GET only. No posting, publishing, webhook
 *      registration or credential change.
 *   2. SSRF PROTECTION: only http/https, no embedded credentials, no
 *      localhost / .local / .internal names, and no private, loopback,
 *      link-local, multicast or reserved IP literals or DNS answers.
 *   3. BOUNDED: hard timeout, hard response-size cap, content-type allowlist.
 *   4. UNTRUSTED INPUT: fetched text is data, never instructions. It is
 *      stored as source content only; it can never change policy or
 *      permissions.
 *   5. HONEST FAILURE: a failed fetch is reported per source (status +
 *      reason); it is never silently turned into an empty "learned" source.
 */

const { createHash } = require('node:crypto');
const { lookup: dnsLookup } = require('node:dns/promises');

const MAX_BYTES = 512 * 1024;
const MAX_CONTENT_CHARS = 20000;
const DEFAULT_TIMEOUT_MS = 10000;
const ALLOWED_CONTENT_TYPES = [
  'text/html',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
  'application/rss+xml',
  'application/atom+xml',
];

class FetchError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FetchError';
    this.code = code;
    Object.assign(this, details);
  }
}

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('ff')) return true; // multicast
  if (lower.startsWith('::ffff:')) return isPrivateIPv4(lower.slice(7));
  return false;
}

function isIpLiteral(host) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
}

function isPrivateAddress(ip) {
  if (typeof ip !== 'string' || ip.length === 0) return true;
  if (ip.includes(':')) return isPrivateIPv6(ip);
  return isPrivateIPv4(ip);
}

/**
 * Validate a founder-fed URL for fetching. Throws FetchError on refusal.
 * Returns the parsed URL.
 */
function assertFetchableUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new FetchError('INVALID_URL', 'A URL is required');
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new FetchError('INVALID_URL', 'URL is not valid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FetchError('UNSUPPORTED_SCHEME', `Only http/https URLs may be fetched (got ${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new FetchError('CREDENTIALS_IN_URL', 'URLs with embedded credentials are refused');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw new FetchError('BLOCKED_HOST', 'Local/internal hostnames are refused');
  }
  if (isIpLiteral(host) && isPrivateAddress(host)) {
    throw new FetchError('BLOCKED_HOST', 'Private, loopback or reserved addresses are refused');
  }
  return url;
}

/** Resolve the hostname and refuse if any answer is a private address. */
async function assertPublicResolution(url, { lookup = dnsLookup } = {}) {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // Literal IPs were already checked by assertFetchableUrl.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return;
  let answers;
  try {
    answers = await lookup(host, { all: true });
  } catch (error) {
    throw new FetchError('DNS_FAILED', `Could not resolve host: ${error.message}`);
  }
  const list = Array.isArray(answers) ? answers : [answers];
  if (list.length === 0) throw new FetchError('DNS_FAILED', 'Host resolved to no addresses');
  for (const answer of list) {
    const address = typeof answer === 'string' ? answer : answer && answer.address;
    if (isPrivateAddress(address)) {
      throw new FetchError('BLOCKED_HOST', 'Host resolves to a private or reserved address');
    }
  }
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Extract a title and readable text from an HTML document. */
function extractFromHtml(html) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : null;
  const text = decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
  return { title, text };
}

function sourceIdForUrl(url) {
  const digest = createHash('sha256').update(String(url)).digest('hex').slice(0, 12);
  return `founder_${digest}`;
}

/**
 * Fetch one founder-fed source. Returns a normalized source object with the
 * fetched content, or throws FetchError.
 */
async function fetchSource(source, {
  fetchImpl = globalThis.fetch,
  lookup = dnsLookup,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = MAX_BYTES,
  now = () => new Date(),
} = {}) {
  if (!source || typeof source !== 'object') throw new FetchError('INVALID_SOURCE', 'source must be an object');
  const url = assertFetchableUrl(source.url);
  await assertPublicResolution(url, { lookup });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'RADARMatrix-TutoringFetcher/1.0', accept: 'text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.1' },
    });
  } catch (error) {
    clearTimeout(timer);
    if (error && (error.name === 'AbortError' || /aborted/i.test(String(error.message)))) {
      throw new FetchError('FETCH_TIMEOUT', `Fetch timed out after ${timeoutMs}ms`);
    }
    throw new FetchError('FETCH_FAILED', `Fetch failed: ${error.message}`);
  }
  clearTimeout(timer);

  if (!response || !response.ok) {
    throw new FetchError('HTTP_ERROR', `Upstream returned HTTP ${response ? response.status : 'unknown'}`, { status: response ? response.status : null });
  }
  const contentType = String((response.headers && response.headers.get && response.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
  if (contentType && !ALLOWED_CONTENT_TYPES.includes(contentType)) {
    throw new FetchError('UNSUPPORTED_CONTENT_TYPE', `Content type not allowed: ${contentType}`);
  }
  const declared = Number((response.headers && response.headers.get && response.headers.get('content-length')) || '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new FetchError('RESPONSE_TOO_LARGE', `Response exceeds ${maxBytes} bytes`);
  }
  const raw = await response.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    throw new FetchError('RESPONSE_TOO_LARGE', `Response exceeds ${maxBytes} bytes`);
  }

  let title = typeof source.title === 'string' && source.title.trim() ? source.title.trim() : null;
  let text = raw;
  if (contentType === 'text/html' || /^\s*<!doctype html/i.test(raw) || /<html[\s>]/i.test(raw)) {
    const extracted = extractFromHtml(raw);
    if (!title && extracted.title) title = extracted.title;
    text = extracted.text;
  } else {
    text = raw.replace(/\s+/g, ' ').trim();
  }
  if (text.length > MAX_CONTENT_CHARS) text = `${text.slice(0, MAX_CONTENT_CHARS)}…`;

  return {
    id: source.id || sourceIdForUrl(url.toString()),
    url: url.toString(),
    title: title || url.hostname,
    kind: 'url',
    trust: source.trust || 'FOUNDER',
    origin: 'founder',
    topics: Array.isArray(source.topics) ? source.topics.map(String) : [],
    content: text,
    fetchedAt: now().toISOString(),
  };
}

/**
 * Fetch a batch of founder-fed sources. Never throws for a single source:
 * each result is { ok: true, source } or { ok: false, id, url, code, message }.
 */
async function fetchSources(sources = [], options = {}) {
  const results = [];
  for (const source of sources) {
    const id = source && source.id ? String(source.id) : (source && source.url ? sourceIdForUrl(source.url) : null);
    const url = source && typeof source.url === 'string' ? source.url : null;
    if (!url) {
      results.push({ ok: false, id, url, code: 'NO_URL', message: 'Source has no URL to fetch' });
      continue;
    }
    try {
      const fetched = await fetchSource(source, options);
      results.push({ ok: true, source: fetched });
    } catch (error) {
      results.push({ ok: false, id, url, code: error.code || 'FETCH_FAILED', message: error.message });
    }
  }
  return results;
}

module.exports = {
  FetchError,
  MAX_BYTES,
  MAX_CONTENT_CHARS,
  DEFAULT_TIMEOUT_MS,
  ALLOWED_CONTENT_TYPES,
  isIpLiteral,
  isPrivateAddress,
  assertFetchableUrl,
  assertPublicResolution,
  extractFromHtml,
  sourceIdForUrl,
  fetchSource,
  fetchSources,
};
