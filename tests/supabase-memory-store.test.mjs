/**
 * RADARMatrix Supabase memory store tests.
 *
 * Exercises SupabaseWorkspaceStore's remember / search / recall / delete
 * against an in-process PostgREST emulator (global fetch stub). This proves
 * the store's request shapes and mapping, not a live Supabase project: no
 * credentials exist in this environment, so a real network call is not made.
 */
import assert from 'node:assert/strict';
import { SupabaseWorkspaceStore } from '../apps/mcp-server/src/runtime/supabase-store.mjs';

const W = 'w_dev';

function makeEmulator() {
  const tables = { workspaces: [{ id: W, name: 'remRADAR', policy_version: '0.4', policy_status: 'active' }], memories: [], decisions: [] };
  const calls = [];
  const fetchStub = async (url, options = {}) => {
    const parsed = new URL(url);
    const table = parsed.pathname.replace('/rest/v1/', '');
    const method = options.method || 'GET';
    calls.push({ table, method, query: parsed.search });
    const rows = tables[table] || (tables[table] = []);
    const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
    if (method === 'POST') {
      const body = JSON.parse(options.body);
      if (!body.created_at) body.created_at = new Date().toISOString();
      rows.push(body);
      return json([body], 201);
    }
    if (method === 'PATCH') {
      const id = parsed.searchParams.get('id')?.replace('eq.', '');
      const ws = parsed.searchParams.get('workspace_id')?.replace('eq.', '');
      const body = JSON.parse(options.body);
      const hit = rows.filter((r) => r.id === id && r.workspace_id === ws && !r.deleted_at);
      hit.forEach((r) => Object.assign(r, body));
      return json(hit);
    }
    let out = rows.slice();
    const ws = parsed.searchParams.get('workspace_id');
    if (ws) out = out.filter((r) => r.workspace_id === ws.replace('eq.', ''));
    if (parsed.searchParams.get('deleted_at') === 'is.null') out = out.filter((r) => !r.deleted_at);
    const or = parsed.searchParams.get('or');
    if (or) {
      const terms = [...or.matchAll(/ilike\.\*([^*]+)\*/g)].map((m) => m[1].toLowerCase());
      out = out.filter((r) => terms.some((t) => `${r.text || ''} ${r.kind || ''} ${r.source || ''}`.toLowerCase().includes(t)));
    }
    const limit = Number(parsed.searchParams.get('limit') || 1000);
    return json(out.slice(0, limit));
  };
  return { tables, calls, fetchStub };
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; console.log(`  \u2713 ${name}`); }
    catch (error) { failed += 1; console.log(`  \u2717 ${name}: ${error.message}`); }
  };

  const emulator = makeEmulator();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = emulator.fetchStub;
  try {
    const store = new SupabaseWorkspaceStore({ url: 'https://example.supabase.co', serviceRoleKey: 'test-key', workspaceId: W });
    await store.init();

    const written = await store.addMemory(W, { text: 'RADARCharts release radar launch plan', kind: 'decision', tags: ['release'], source: 'operator', recorded_by: 'admin_123' });
    check('write is stored in the memories table', () => {
      assert.match(written.id, /^memory_/);
      assert.equal(emulator.tables.memories.length, 1);
      assert.equal(emulator.tables.memories[0].text, 'RADARCharts release radar launch plan');
    });
    check('write retains workspace, source, timestamp and provenance', () => {
      assert.equal(written.workspace_id, W);
      assert.equal(written.source, 'operator');
      assert.ok(written.created_at);
      assert.equal(written.provenance.origin, 'radar.remember');
      assert.equal(written.provenance.recorded_by, 'admin_123');
    });

    const found = await store.searchMemories(W, 'release radar');
    check('search returns the actual matching record', () => {
      assert.equal(found.length, 1);
      assert.equal(found[0].id, written.id);
      assert.equal(found[0].provenance.recorded_by, 'admin_123');
    });
    const miss = await store.searchMemories(W, 'zzz-no-such-term');
    check('non-matching search returns zero results', () => assert.equal(miss.length, 0));

    const decision = await store.addDecision(W, { action: 'approve_release', reason: 'Owner approved the release plan', recorded_by: 'admin_123' });
    const decisions = await store.listDecisions(W);
    check('decision is stored and listed with provenance', () => {
      assert.match(decision.id, /^decision_/);
      assert.ok(decisions.some((d) => d.id === decision.id && d.provenance.recorded_by === 'admin_123'));
    });

    const removed = await store.deleteMemory(W, written.id);
    const afterDelete = await store.searchMemories(W, 'release radar');
    check('delete removes the memory from search', () => {
      assert.equal(removed.deleted, true);
      assert.equal(afterDelete.length, 0);
    });

    check('workspace isolation rejects another workspace', async () => {
      await assert.rejects(() => store.searchMemories('w_other', 'release radar'), /WORKSPACE_NOT_FOUND/);
    });
    check('empty memory text is refused', async () => {
      await assert.rejects(() => store.addMemory(W, { text: '   ' }), /MEMORY_TEXT_REQUIRED/);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log(`\nSupabase memory store tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
