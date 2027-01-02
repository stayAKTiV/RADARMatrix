/**
 * Persistence Consolidation Tests (Phase 3)
 *
 * Verifies the D1-canonical persistence architecture:
 *  - governed memory runs on the D1 backend (migration 0009) with policy
 *    enforcement identical to the file backend (memory-store.cjs unchanged)
 *  - audit records are append-only at BOTH layers: save() refuses a snapshot
 *    that drops/alters one, and SQL triggers refuse UPDATE/DELETE
 *  - workspace isolation holds at the storage layer: a backend scoped to
 *    workspace A never loads workspace B rows
 *  - encrypted backup -> wipe -> restore round-trip preserves row counts,
 *    checksum and sample records; tampered ciphertext and missing keys fail
 *    closed; workspace mismatch is refused before any delete
 *  - the retired Supabase store reports unavailable honestly (no credentials
 *    -> SUPABASE_SERVER_CREDENTIALS_REQUIRED, never a silent empty store)
 *
 * The D1 binding is shimmed over node:sqlite (same pattern as webhook-d1).
 * This verifies adapter contracts and SQL; it does NOT verify Cloudflare
 * D1/R2 themselves.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const backup = require('../apps/mcp-server/src/runtime/persistence-backup.cjs');
const { createMemoryStore } = require('../apps/mcp-server/src/runtime/memory-store.cjs');

const { createD1MemoryPersistence, createDurableMemoryStoreOnD1 } = await import('../apps/mcp-server/src/runtime/webhooks/d1-memory-store.ts');
const { SupabaseWorkspaceStore } = await import('../apps/mcp-server/src/runtime/supabase-store.mjs');

const MIGRATIONS = [
  '0002_event_gateway.sql',
  '0003_agent_operations.sql',
  '0004_webhook_rate_limits.sql',
  '0006_operations.sql',
  '0008_canonical_task_envelope.sql',
  '0009_memory_store.sql',
];
const KEY = crypto.randomBytes(32).toString('hex');

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() {
        const result = db.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) {
        const row = db.prepare(sql).get(...values);
        if (!row) return null;
        return column ? row[column] : row;
      },
    };
    return statement;
  }
  return { db, prepare, async batch() { throw new Error('batch not implemented in shim'); }, async exec(sql) { db.exec(sql); } };
}

function freshD1() {
  const shim = createSqliteD1();
  for (const name of MIGRATIONS) {
    shim.db.exec(readFileSync(new URL(`../apps/mcp-server/migrations/${name}`, import.meta.url), 'utf8'));
  }
  return shim;
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
    catch (error) { failed += 1; console.error(`  ✗ ${name}: ${error.message}`); }
  };
  const throwsCode = (fn, code) => {
    try { fn(); return false; } catch (e) { return e.code === code; }
  };
  const rejectsCode = async (promise, code) => {
    try { await promise; return false; } catch (e) { return e.code === code; }
  };

  // --- D1 memory backend: round-trip + policy parity ------------------------
  await checkAsync('P3-1: D1 memory backend persists across re-instantiation', async () => {
    const shim = freshD1();
    const s1 = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    const rec = s1.write('cza_of_rem', { scope: 'founder', content: 'Founder principle: evidence before claims.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    const auditRec = s1.write('runtime', { scope: 'audit', content: 'Audit event.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await s1.flush();
    const s2 = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    assert.equal(s2.size(), 2);
    assert.ok(s2.read('cza_of_rem').records.some((r) => r.id === rec.id));
    assert.ok(s2.read('irus_security_intelligence').records.some((r) => r.id === auditRec.id));
    // sequence survives: next id must not collide
    const next = s2.write('rem_all_father', { scope: 'organization', content: 'Org context.' });
    assert.notEqual(next.id, rec.id);
    assert.notEqual(next.id, auditRec.id);
    await s2.flush();
  });

  await checkAsync('P3-2: policy enforcement identical on D1 backend', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    assert.ok(throwsCode(() => s.write('cza_of_rem', { scope: 'organization', content: 'x' }), 'PERMISSION_DENIED'));
    assert.ok(throwsCode(() => s.write('irus_security_intelligence', { scope: 'audit', content: 'x' }), 'PERMISSION_DENIED'));
    assert.ok(throwsCode(() => s.write('succubus_research_intelligence', { scope: 'research', content: 'x', provenance: 'VERIFIED' }), 'VERIFICATION_ATTRIBUTION_REQUIRED'));
    assert.ok(throwsCode(() => s.write('radarforge_engineering_orchestrator', { scope: 'project', content: 'x' }), 'PROJECT_REQUIRED'));
    await s.flush();
  });

  await checkAsync('P3-3: save() refuses a snapshot that drops or alters an audit record', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    const auditRec = s.write('runtime', { scope: 'audit', content: 'Immutable.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await s.flush();
    const persistence = await createD1MemoryPersistence(shim, { workspaceId: 'w_founder' });
    const snap = await persistence.loadSnapshot();
    const dropped = { ...snap, records: snap.records.filter((r) => r.id !== auditRec.id) };
    assert.ok(await rejectsCode(persistence.saveSnapshot(dropped), 'AUDIT_APPEND_ONLY'));
    const altered = { ...snap, records: snap.records.map((r) => (r.id === auditRec.id ? { ...r, content: 'tampered' } : r)) };
    assert.ok(await rejectsCode(persistence.saveSnapshot(altered), 'AUDIT_APPEND_ONLY'));
  });

  await checkAsync('P3-4: SQL triggers refuse UPDATE/DELETE on memory_audit_append', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    s.write('runtime', { scope: 'audit', content: 'Immutable.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await s.flush();
    assert.throws(() => shim.db.prepare("UPDATE memory_audit_append SET payload_json = '{}'").run(), /append-only/);
    assert.throws(() => shim.db.prepare('DELETE FROM memory_audit_append').run(), /append-only/);
  });

  await checkAsync('P3-5: workspace isolation at the storage layer', async () => {
    const shim = freshD1();
    const a = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_alpha' });
    const secret = a.write('cza_of_rem', { scope: 'founder', content: 'Alpha-only principle.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    await a.flush();
    const b = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_beta' });
    assert.equal(b.size(), 0);
    assert.ok(!b.read('cza_of_rem').records.some((r) => r.id === secret.id));
    // rows really are keyed by workspace in storage
    const rows = shim.db.prepare('SELECT workspace_id FROM memory_records').all();
    assert.ok(rows.length === 1 && rows[0].workspace_id === 'w_alpha');
  });

  await checkAsync('P3-6: purgeExpired removes expired records but never audit rows (D1)', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    const auditRec = s.write('runtime', { scope: 'audit', content: 'Keep me.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    const expiring = s.write('radar_orchestrator', { scope: 'session', sessionId: 's1', content: 'scratch', expiresAt: '2000-01-01T00:00:00.000Z' });
    await s.flush();
    const removed = s.purgeExpired();
    await s.flush();
    assert.equal(removed, 1);
    const s2 = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    assert.ok(!s2.read('radar_orchestrator', { sessionId: 's1' }).records.some((r) => r.id === expiring.id));
    assert.ok(s2.read('irus_security_intelligence').records.some((r) => r.id === auditRec.id));
  });

  // --- Backup / restore --------------------------------------------------------
  await checkAsync('P3-7: encrypted backup -> wipe -> restore round-trip', async () => {
    const source = freshD1();
    const s = await createDurableMemoryStoreOnD1(source, { workspaceId: 'w_founder' });
    s.write('cza_of_rem', { scope: 'founder', content: 'Backup me.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    s.write('runtime', { scope: 'audit', content: 'Audit trail.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await s.flush();
    source.db.prepare(
      `INSERT INTO agent_tasks (task_id, kind, agent_id, priority, status, cycle_stage, input_json, max_attempts, execution_log_json, workspace_id, idempotency_key, contract_state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('task_p3_1', 'agent.plan', 'research-agent', 'NORMAL', 'PENDING', 'QUEUED', '{}', 3, '[]', 'w_founder', 'p3-req-1', 'PENDING', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');

    const exported = await backup.exportSnapshot(source, { workspaceId: 'w_founder' });
    assert.ok(exported.manifest.tables.memory_records >= 1);
    assert.ok(exported.manifest.checksumSha256);
    const envelope = backup.encryptSnapshot(exported, KEY);
    // ciphertext must not contain the plaintext content
    assert.ok(!JSON.stringify(envelope).includes('Backup me.'));

    const target = freshD1();
    const decrypted = backup.decryptSnapshot(envelope, KEY);
    backup.verifyChecksum(decrypted);
    const result = await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: 'w_founder' });
    assert.equal(result.restored.memory_records, exported.manifest.tables.memory_records);
    assert.equal(result.restored.memory_audit_append, exported.manifest.tables.memory_audit_append);
    assert.equal(result.restored.agent_tasks, 1);
    const row = target.db.prepare('SELECT payload_json FROM memory_records').get();
    assert.ok(JSON.parse(row.payload_json).content === 'Backup me.');
  });

  await checkAsync('P3-8: tampered backup fails closed; missing key fails closed', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    s.write('cza_of_rem', { scope: 'founder', content: 'Sealed.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    await s.flush();
    const exported = await backup.exportSnapshot(shim, { workspaceId: 'w_founder' });
    const envelope = backup.encryptSnapshot(exported, KEY);
    const tampered = { ...envelope, ciphertext: Buffer.from('forged').toString('base64') };
    assert.ok(throwsCode(() => backup.decryptSnapshot(tampered, KEY), 'DECRYPT_FAILED'));
    assert.ok(throwsCode(() => backup.decryptSnapshot(envelope, crypto.randomBytes(32).toString('hex')), 'DECRYPT_FAILED'));
    assert.ok(throwsCode(() => backup.encryptSnapshot(exported, ''), 'BACKUP_KEY_REQUIRED'));
    assert.ok(throwsCode(() => backup.encryptSnapshot(exported, 'too-short'), 'BACKUP_KEY_INVALID'));
    // checksum tamper (decrypted payload altered) is refused before restore
    const decrypted = backup.decryptSnapshot(envelope, KEY);
    decrypted.tables.memory_records[0].payload_json = '{"tampered":true}';
    assert.ok(throwsCode(() => backup.verifyChecksum(decrypted), 'CHECKSUM_MISMATCH'));
  });

  await checkAsync('P3-9: restore refuses workspace mismatch before deleting', async () => {
    const source = freshD1();
    const s = await createDurableMemoryStoreOnD1(source, { workspaceId: 'w_founder' });
    s.write('cza_of_rem', { scope: 'founder', content: 'Mine.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    await s.flush();
    const exported = await backup.exportSnapshot(source, { workspaceId: 'w_founder' });
    const decrypted = backup.decryptSnapshot(backup.encryptSnapshot(exported, KEY), KEY);
    const target = freshD1();
    const t = await createDurableMemoryStoreOnD1(target, { workspaceId: 'w_other' });
    t.write('cza_of_rem', { scope: 'founder', content: 'Other workspace data.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    await t.flush();
    let code = null;
    try { await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: 'w_other' }); }
    catch (e) { code = e.code; }
    assert.equal(code, 'WORKSPACE_MISMATCH');
    // target untouched
    const after = await createDurableMemoryStoreOnD1(target, { workspaceId: 'w_other' });
    assert.ok(after.read('cza_of_rem').records.some((r) => r.content === 'Other workspace data.'));
  });

  await checkAsync('P3-10: dry-run restore verifies without writing', async () => {
    const shim = freshD1();
    const s = await createDurableMemoryStoreOnD1(shim, { workspaceId: 'w_founder' });
    s.write('cza_of_rem', { scope: 'founder', content: 'Dry run.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    await s.flush();
    const exported = await backup.exportSnapshot(shim, { workspaceId: 'w_founder' });
    const decrypted = backup.decryptSnapshot(backup.encryptSnapshot(exported, KEY), KEY);
    const target = freshD1();
    const result = await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: 'w_founder', dryRun: true });
    assert.equal(result.dryRun, true);
    const count = target.db.prepare('SELECT COUNT(*) AS c FROM memory_records').get();
    assert.equal(Number(count.c), 0);
  });

  // --- Retired Supabase path stays honest -------------------------------------
  await checkAsync('P3-11: Supabase store without credentials fails closed (retired path)', async () => {
    const store = new SupabaseWorkspaceStore({ url: undefined, serviceRoleKey: undefined });
    let message = null;
    try { await store.init(); } catch (e) { message = e.message; }
    assert.equal(message, 'SUPABASE_SERVER_CREDENTIALS_REQUIRED');
    assert.equal(store.ready, false);
  });

  await checkAsync('P3-12: in-memory store (no backend) still works unchanged', async () => {
    const store = createMemoryStore({});
    const rec = store.write('cza_of_rem', { scope: 'founder', content: 'Ephemeral.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    assert.ok(store.read('cza_of_rem').records.some((r) => r.id === rec.id));
    assert.equal(store.durable, false);
  });

  console.log(`Persistence consolidation: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}
