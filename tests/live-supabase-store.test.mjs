/**
 * RADARMatrix live Supabase store verification.
 *
 * Runs SupabaseWorkspaceStore against a REAL PostgREST server over HTTP on top
 * of a REAL PostgreSQL database that has had migrations 001 and 002 applied.
 * This is the same request path the production Supabase project uses
 * (/rest/v1/<table> with apikey + Bearer service-role credentials), so it
 * proves the store's SQL/PostgREST contract rather than a fetch stub.
 *
 * Point it at a target with:
 *   RADARMATRIX_LIVE_SUPABASE_URL   e.g. http://127.0.0.1:3000
 *   RADARMATRIX_LIVE_SUPABASE_KEY   service-role JWT
 *   RADARMATRIX_LIVE_WORKSPACE_ID   default w_dev
 *
 * Exits non-zero on any failure (fail-closed).
 */
import assert from 'node:assert/strict';
import { SupabaseWorkspaceStore } from '../apps/mcp-server/src/runtime/supabase-store.mjs';

const URL_BASE = process.env.RADARMATRIX_LIVE_SUPABASE_URL;
const KEY = process.env.RADARMATRIX_LIVE_SUPABASE_KEY;
const W = process.env.RADARMATRIX_LIVE_WORKSPACE_ID || 'w_dev';

let passed = 0;
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  \u2717 ${name}: ${error.message}`);
  }
};

export async function runLiveTests() {
  if (!URL_BASE || !KEY) {
    console.log('LIVE_SUPABASE_CREDENTIALS_ABSENT: set RADARMATRIX_LIVE_SUPABASE_URL and RADARMATRIX_LIVE_SUPABASE_KEY');
    return { passed: 0, failed: 0, skipped: true };
  }

  const store = new SupabaseWorkspaceStore({ url: URL_BASE, serviceRoleKey: KEY, workspaceId: W });
  await store.init();
  console.log(`Live target: ${URL_BASE} workspace=${W}\n`);

  const marker = `live-verify-${Date.now()}`;
  let memoryId = null;

  await check('init() reaches the live project and finds the workspace', async () => {
    assert.equal(store.ready, true);
  });

  await check('write is stored in the live memories table', async () => {
    const written = await store.addMemory(W, {
      text: `RADARCharts release radar launch plan ${marker}`,
      kind: 'decision',
      tags: ['release', marker],
      source: 'operator',
      recorded_by: 'admin_123',
    });
    memoryId = written.id;
    assert.match(written.id, /^memory_/);
    assert.equal(written.workspace_id, W);
    assert.equal(written.source, 'operator');
    assert.ok(written.created_at, 'created_at must be returned by the database');
  });

  await check('the row is independently readable from the live database', async () => {
    const rows = await store.request(`/rest/v1/memories?id=eq.${encodeURIComponent(memoryId)}&select=*`);
    assert.equal(rows.length, 1, 'exactly one row must exist for the written id');
    assert.equal(rows[0].workspace_id, W);
    assert.match(rows[0].text, new RegExp(marker));
  });

  await check('search returns the actual matching record', async () => {
    const found = await store.searchMemories(W, marker);
    assert.equal(found.length, 1, 'search must return the written record');
    assert.equal(found[0].id, memoryId);
  });

  await check('provenance is intact after the round trip', async () => {
    const [row] = await store.searchMemories(W, marker);
    assert.equal(row.provenance.origin, 'radar.remember');
    assert.equal(row.provenance.recorded_by, 'admin_123');
    assert.deepEqual(row.tags, ['release', marker]);
  });

  await check('non-matching search returns zero results', async () => {
    const miss = await store.searchMemories(W, `zzz-no-such-term-${marker}`);
    assert.equal(miss.length, 0);
  });

  await check('workspace isolation holds at the database level', async () => {
    // A second workspace with its own memory must not leak into W's search.
    await store.request('/rest/v1/workspaces', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ id: 'w_live_other', name: 'Other workspace', policy_version: '0.4', policy_status: 'active' }),
    });
    await store.request('/rest/v1/memories', {
      method: 'POST',
      body: JSON.stringify({
        id: `memory_other_${marker}`,
        workspace_id: 'w_live_other',
        kind: 'note',
        text: `other workspace note ${marker}`,
        source: 'operator',
        provenance: { origin: 'test' },
        tags: [],
      }),
    });
    const scoped = await store.searchMemories(W, marker);
    assert.equal(scoped.length, 1, 'only the W record may be returned');
    assert.ok(scoped.every((r) => r.workspace_id === W), 'no cross-workspace rows');

    // A store bound to the other workspace sees only its own record.
    const otherStore = new SupabaseWorkspaceStore({ url: URL_BASE, serviceRoleKey: KEY, workspaceId: 'w_live_other' });
    await otherStore.init();
    const other = await otherStore.searchMemories('w_live_other', marker);
    assert.equal(other.length, 1);
    assert.equal(other[0].workspace_id, 'w_live_other');
    assert.ok(other.every((r) => r.workspace_id === 'w_live_other'), 'no cross-workspace rows');
  });

  await check('the store refuses a workspace it is not bound to', async () => {
    await assert.rejects(() => store.searchMemories('w_not_mine', marker), /WORKSPACE_NOT_FOUND/);
  });

  await check('empty memory text is refused before it reaches the database', async () => {
    await assert.rejects(() => store.addMemory(W, { text: '   ' }), /MEMORY_TEXT_REQUIRED/);
  });

  await check('decision is stored and listed with provenance', async () => {
    const decision = await store.addDecision(W, {
      action: 'approve_release',
      reason: `Owner approved the release plan ${marker}`,
      recorded_by: 'admin_123',
    });
    assert.match(decision.id, /^decision_/);
    const listed = await store.listDecisions(W);
    assert.ok(listed.some((d) => d.id === decision.id && d.provenance.recorded_by === 'admin_123'));
  });

  await check('delete soft-deletes and removes the memory from search', async () => {
    const removed = await store.deleteMemory(W, memoryId);
    assert.equal(removed.deleted, true);
    const after = await store.searchMemories(W, marker);
    assert.equal(after.length, 0, 'deleted memory must not be returned');
  });

  await check('the deleted row is retained, not destroyed', async () => {
    const rows = await store.request(`/rest/v1/memories?id=eq.${encodeURIComponent(memoryId)}&select=id,deleted_at`);
    assert.equal(rows.length, 1, 'soft delete keeps the row');
    assert.ok(rows[0].deleted_at, 'deleted_at must be set');
  });

  console.log(`\nLive Supabase store tests: ${passed} passed, ${failed} failed`);
  return { passed, failed, skipped: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runLiveTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
