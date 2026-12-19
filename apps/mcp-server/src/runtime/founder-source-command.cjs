'use strict';

/**
 * RADARMatrix Founder Source Command (Data-Metrics Tutoring Engine).
 *
 * The founder command that feeds new sources (URLs, documents, notes) into the
 * tutoring engine. Accepted sources are stored with origin "founder" and a
 * trust tier, and are picked up by the next daily tutoring cycle.
 *
 * Design rules (do not relax):
 *   1. DEFAULT DENY: every submission requires an authorizer that explicitly
 *      approves the acting founder (same gate as founder-controls.cjs).
 *   2. FOUNDER-ORIGIN: stored sources always carry origin "founder"; the
 *      trust tier defaults to FOUNDER and may be lowered explicitly.
 *   3. VALIDATED: kind must be url/document/note/dataset/feed; a url source
 *      must carry a fetchable http(s) URL (SSRF checks run at fetch time and
 *      the URL is validated here too); content is bounded.
 *   4. UNTRUSTED CONTENT: source content is data, never instructions.
 *   5. AUDITED: every accepted and rejected submission is recorded.
 *   6. IDEMPOTENT: a source id is deterministic for a URL (or supplied id), so
 *      re-submitting the same source updates it instead of duplicating it.
 */

const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { assertFetchableUrl, sourceIdForUrl } = require('./source-fetcher.cjs');

const TRUST_TIERS = ['FOUNDER', 'PRIMARY', 'SECONDARY', 'UNVERIFIED'];
const SOURCE_KINDS = ['url', 'document', 'note', 'dataset', 'feed'];
const MAX_CONTENT_CHARS = 20000;

class FounderSourceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FounderSourceError';
    this.code = code;
    Object.assign(this, details);
  }
}

function normalizeFounderSource(input, index = 0) {
  if (!input || typeof input !== 'object') {
    throw new FounderSourceError('INVALID_SOURCE', 'source must be an object');
  }
  const kind = SOURCE_KINDS.includes(input.kind) ? input.kind : (input.url ? 'url' : 'note');
  const url = typeof input.url === 'string' && input.url.trim() ? input.url.trim() : null;
  if (kind === 'url' && !url) {
    throw new FounderSourceError('URL_REQUIRED', 'A url source requires a url');
  }
  if (url) assertFetchableUrl(url);
  const content = typeof input.content === 'string' ? input.content : '';
  if (kind !== 'url' && content.trim() === '') {
    throw new FounderSourceError('CONTENT_REQUIRED', `A ${kind} source requires content`);
  }
  const trust = TRUST_TIERS.includes(input.trust) ? input.trust : 'FOUNDER';
  const id = input.id
    ? String(input.id)
    : (url ? sourceIdForUrl(url) : `founder_${createHash('sha256').update(`${kind}:${input.title || ''}:${content}`).digest('hex').slice(0, 12)}`);
  return {
    id,
    url,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim() : (url || `Founder ${kind} ${index + 1}`),
    kind,
    trust,
    origin: 'founder',
    topics: Array.isArray(input.topics) ? input.topics.map(String) : [],
    content: content.length > MAX_CONTENT_CHARS ? `${content.slice(0, MAX_CONTENT_CHARS)}…` : content,
    fetchedAt: null,
  };
}

/** File-backed source store for local use and tests (same interface as D1). */
function createFileSourceStore({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new FounderSourceError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);
  function load() {
    if (!existsSync(path)) return { sources: {} };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed.sources !== 'object') throw new FounderSourceError('CORRUPT_STORE', 'Founder source store is malformed');
    return parsed;
  }
  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }
  return {
    filePath: path,
    async upsert(source) {
      const state = load();
      const prior = state.sources[source.id];
      const stamp = now().toISOString();
      state.sources[source.id] = {
        ...source,
        firstSeenAt: prior ? prior.firstSeenAt : stamp,
        lastSeenAt: stamp,
      };
      persist(state);
      return state.sources[source.id];
    },
    async list() {
      return Object.values(load().sources);
    },
    async listFounder() {
      return Object.values(load().sources).filter((s) => s.origin === 'founder');
    },
  };
}

/**
 * Submit founder-fed sources. Default-deny: requires an authorizer that
 * approves the acting founder. Returns a receipt; invalid sources are
 * reported per item and never silently dropped.
 */
async function submitFounderSources({
  sources = [],
  actorId,
  authorization,
  authorizer = null,
  store,
  audit = null,
  now = () => new Date(),
} = {}) {
  if (!actorId || typeof actorId !== 'string') {
    throw new FounderSourceError('ACTOR_REQUIRED', 'An actorId is required for founder source commands');
  }
  if (!store || typeof store.upsert !== 'function') {
    throw new FounderSourceError('STORE_REQUIRED', 'A source store is required');
  }
  let allowed = false;
  if (typeof authorizer === 'function') {
    allowed = await authorizer({ actorId, action: 'founder_sources_submit', authorization });
  }
  if (!allowed) {
    if (audit && typeof audit.record === 'function') {
      try { await audit.record({ eventType: 'founder_sources.denied', actorId, outcome: 'denied' }); } catch { /* audit failure never masks the outcome */ }
    }
    throw new FounderSourceError('UNAUTHORIZED', 'Founder authorization required for: founder_sources_submit');
  }
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new FounderSourceError('SOURCES_REQUIRED', 'At least one source is required');
  }

  const accepted = [];
  const rejected = [];
  for (let i = 0; i < sources.length; i += 1) {
    try {
      const normalized = normalizeFounderSource(sources[i], i);
      const stored = await store.upsert(normalized);
      accepted.push({ id: stored.id, kind: stored.kind, trust: stored.trust, url: stored.url, title: stored.title });
    } catch (error) {
      rejected.push({ index: i, code: error.code || 'INVALID_SOURCE', message: error.message });
    }
  }
  const receipt = {
    command: 'founder_sources_submit',
    actorId,
    submittedAt: now().toISOString(),
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    accepted,
    rejected,
  };
  if (audit && typeof audit.record === 'function') {
    try {
      await audit.record({ eventType: 'founder_sources.submitted', actorId, outcome: 'applied', details: { accepted: accepted.length, rejected: rejected.length } });
    } catch { /* audit failure never masks the outcome */ }
  }
  return receipt;
}

module.exports = {
  FounderSourceError,
  TRUST_TIERS,
  SOURCE_KINDS,
  normalizeFounderSource,
  createFileSourceStore,
  submitFounderSources,
};
