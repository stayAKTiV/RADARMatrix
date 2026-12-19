/**
 * RADARMatrix Tutoring Fetch + Founder Source Command Tests
 *
 * Verifies:
 *   - founder command stores founder-origin sources (default-deny, audited,
 *     idempotent by id) and rejects invalid sources per item
 *   - the fetching step pulls founder-fed URL content (SSRF-guarded, bounded,
 *     content-type allowlist) and reports failures honestly
 *   - fetched material is ingested into the tutoring cycle and tutors agents
 *   - D1 store upsert/listFounder works and the daily cycle picks up founder
 *     sources
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const tutor = require('../apps/mcp-server/src/runtime/data-metrics-tutoring.cjs');
const fetcher = require('../apps/mcp-server/src/runtime/source-fetcher.cjs');
const cmd = require('../apps/mcp-server/src/runtime/founder-source-command.cjs');
const { createD1TutoringStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-tutoring.ts');

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const MIGRATION_0007 = readFileSync(new URL('../apps/mcp-server/migrations/0007_tutoring.sql', import.meta.url), 'utf8');

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) { const row = db.prepare(sql).get(...values); if (!row) return null; return column ? row[column] : row; },
    };
    return statement;
  }
  return { db, prepare, async batch() { throw new Error('not implemented'); }, async exec(sql) { db.exec(sql); } };
}

const fakeFetch = (body, { status = 200, contentType = 'text/html' } = {}) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : k.toLowerCase() === 'content-length' ? String(Buffer.byteLength(body)) : null) },
  async text() { return body; },
});
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };
  const checkAsync = async (name, fn) => { try { await fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  const agentRegistry = readJson('../apps/agent-skills/agent-registry.json');
  const routingRegistry = readJson('../apps/agent-skills/registry.json');
  const workforceMap = readJson('../apps/agent-skills/workforce-map.json');

  // --- founder command ---------------------------------------------------------
  await checkAsync('F1: founder command is default-deny without an authorizer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm-src-'));
    const store = cmd.createFileSourceStore({ filePath: join(dir, 'sources.json') });
    await assert.rejects(
      () => cmd.submitFounderSources({ sources: [{ kind: 'note', content: 'x' }], actorId: 'founder', store }),
      /authorization required/,
    );
    assert.equal((await store.list()).length, 0);
  });

  await checkAsync('F2: founder command stores founder-origin sources, audited, idempotent by id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm-src-'));
    const store = cmd.createFileSourceStore({ filePath: join(dir, 'sources.json') });
    const audit = [];
    const authorizer = async ({ actorId }) => actorId === 'founder';
    const first = await cmd.submitFounderSources({
      sources: [
        { kind: 'url', url: 'https://example.com/market-guide', title: 'Market guide', topics: ['market-intelligence'] },
        { kind: 'note', content: 'Founder note on community relationships', title: 'Community note' },
      ],
      actorId: 'founder', authorization: 'owner-session', authorizer, store, audit: { record: async (e) => audit.push(e) },
    });
    assert.equal(first.acceptedCount, 2);
    assert.equal(first.rejectedCount, 0);
    const stored = await store.listFounder();
    assert.equal(stored.length, 2);
    for (const s of stored) { assert.equal(s.origin, 'founder'); assert.equal(s.trust, 'FOUNDER'); }
    assert.ok(audit.some((e) => e.eventType === 'founder_sources.submitted'));
    // Re-submitting the same URL updates instead of duplicating.
    const second = await cmd.submitFounderSources({
      sources: [{ kind: 'url', url: 'https://example.com/market-guide', title: 'Market guide v2' }],
      actorId: 'founder', authorization: 'owner-session', authorizer, store,
    });
    assert.equal(second.acceptedCount, 1);
    assert.equal((await store.list()).length, 2);
  });

  await checkAsync('F3: founder command rejects invalid sources per item (no silent drop)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm-src-'));
    const store = cmd.createFileSourceStore({ filePath: join(dir, 'sources.json') });
    const receipt = await cmd.submitFounderSources({
      sources: [
        { kind: 'url', url: 'http://127.0.0.1/secret' },
        { kind: 'note', content: '' },
        { kind: 'note', content: 'valid note' },
      ],
      actorId: 'founder', authorization: 'owner-session', authorizer: async () => true, store,
    });
    assert.equal(receipt.acceptedCount, 1);
    assert.equal(receipt.rejectedCount, 2);
    assert.ok(receipt.rejected.some((r) => r.code === 'BLOCKED_HOST'));
    assert.ok(receipt.rejected.some((r) => r.code === 'CONTENT_REQUIRED'));
  });

  // --- SSRF / URL validation ---------------------------------------------------
  check('F4: URL validation refuses non-http, credentials, local and private hosts', () => {
    for (const bad of ['ftp://example.com/x', 'http://user:pass@example.com/', 'http://localhost/', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://foo.internal/']) {
      assert.throws(() => fetcher.assertFetchableUrl(bad), /refused|Only http|not valid|required/i, bad);
    }
    assert.ok(fetcher.assertFetchableUrl('https://example.com/a'));
  });

  await checkAsync('F5: DNS resolution to a private address is refused', async () => {
    const url = fetcher.assertFetchableUrl('https://rebind.example.com/');
    await assert.rejects(() => fetcher.assertPublicResolution(url, { lookup: async () => [{ address: '10.1.2.3' }] }), /private or reserved/);
    await fetcher.assertPublicResolution(url, { lookup: publicLookup });
  });

  // --- fetching step -----------------------------------------------------------
  await checkAsync('F6: fetching pulls founder-fed URL content and extracts readable text', async () => {
    const result = await fetcher.fetchSource(
      { url: 'https://example.com/guide', title: null, topics: ['market-intelligence'] },
      { fetchImpl: fakeFetch('<html><head><title>Market Guide</title><script>evil()</script></head><body><p>Market intelligence evidence.</p></body></html>'), lookup: publicLookup },
    );
    assert.equal(result.origin, 'founder');
    assert.equal(result.kind, 'url');
    assert.equal(result.title, 'Market Guide');
    assert.ok(result.content.includes('Market intelligence evidence.'));
    assert.ok(!result.content.includes('evil()'));
    assert.ok(result.fetchedAt);
  });

  await checkAsync('F7: fetch failures are reported honestly (HTTP error, timeout, content type, size)', async () => {
    const url = 'https://example.com/x';
    await assert.rejects(() => fetcher.fetchSource({ url }, { fetchImpl: fakeFetch('nope', { status: 404 }), lookup: publicLookup }), (e) => e.code === 'HTTP_ERROR');
    await assert.rejects(() => fetcher.fetchSource({ url }, { fetchImpl: fakeFetch('x', { contentType: 'application/octet-stream' }), lookup: publicLookup }), (e) => e.code === 'UNSUPPORTED_CONTENT_TYPE');
    await assert.rejects(() => fetcher.fetchSource({ url }, { fetchImpl: fakeFetch('x'.repeat(600 * 1024), { contentType: 'text/plain' }), lookup: publicLookup }), (e) => e.code === 'RESPONSE_TOO_LARGE');
    const aborting = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
    await assert.rejects(() => fetcher.fetchSource({ url }, { fetchImpl: aborting, lookup: publicLookup }), (e) => e.code === 'FETCH_TIMEOUT');
  });

  await checkAsync('F8: fetchFounderSources ingests fetched URLs and passes notes through; failures listed', async () => {
    const out = await tutor.fetchFounderSources(
      [
        { id: 'u1', kind: 'url', url: 'https://example.com/market', topics: ['market-intelligence'] },
        { id: 'u2', kind: 'url', url: 'https://example.com/broken' },
        { id: 'n1', kind: 'note', content: 'market intelligence note', title: 'Note' },
      ],
      {
        lookup: publicLookup,
        fetchImpl: async (u) => (String(u).includes('broken')
          ? { ok: false, status: 500, headers: { get: () => null }, async text() { return ''; } }
          : { ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) }, async text() { return '<html><title>Market</title><body>market intelligence evidence</body></html>'; } }),
      },
    );
    assert.equal(out.fetched.length, 1);
    assert.equal(out.failures.length, 1);
    assert.equal(out.failures[0].code, 'HTTP_ERROR');
    assert.equal(out.sources.length, 2);
    const cycle = tutor.runTutoringCycle({ day: '2026-12-19', sources: out.sources, agentRegistry, routingRegistry, workforceMap });
    assert.equal(cycle.metrics.founderSources, 2);
    assert.ok(cycle.metrics.agentsTutored > 0);
  });

  // --- D1 store + founder command ---------------------------------------------
  await checkAsync('F9: D1 store upserts founder sources and the daily cycle picks them up', async () => {
    const shim = createSqliteD1();
    shim.db.exec(MIGRATION_0007);
    const store = createD1TutoringStore(shim, { now: () => new Date('2026-12-19T06:00:00Z') });
    const receipt = await cmd.submitFounderSources({
      sources: [{ kind: 'note', content: 'market intelligence founder note', title: 'Founder note', topics: ['market-intelligence'] }],
      actorId: 'founder', authorization: 'owner-session', authorizer: async () => true, store: store.sources,
    });
    assert.equal(receipt.acceptedCount, 1);
    const founder = await store.sources.listFounder();
    assert.equal(founder.length, 1);
    assert.equal(founder[0].origin, 'founder');
    const cycle = await store.runDailyCycle({ day: '2026-12-19', sources: founder });
    assert.equal(cycle.metrics.founderSources, 1);
    assert.ok(cycle.metrics.agentsTutored > 0);
  });

  console.log(`Tutoring fetch + founder command tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runAllTests();
  process.exit(r.failed > 0 ? 1 : 0);
}
