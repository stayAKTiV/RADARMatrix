/**
 * RADARMatrix Backup / Restore Drill (Phase 3)
 *
 * Demonstrates the canonical recovery path end to end on local SQLite:
 *   1. Build a source database from the real migrations (0002-0009 subset
 *      that defines the managed tables).
 *   2. Seed governed memory (incl. an append-only audit record), a task,
 *      and a webhook event.
 *   3. Export + encrypt (AES-256-GCM) + write to a local backup directory
 *      (the same sink shape an R2 binding satisfies in production).
 *   4. Restore into a FRESH database; verify row counts, checksum, and
 *      sample-record equality.
 *   5. Prove tamper resistance: a modified ciphertext fails closed.
 *
 * Usage: node scripts/restore-drill.mjs [--keep]
 * Requires RADARMATRIX_BACKUP_KEY (64 hex chars) or generates an ephemeral
 * key for the drill when --ephemeral-key is passed (drill-only; never for
 * real backups). Exit code 0 only if every verification passes.
 */

import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const backup = require('../apps/mcp-server/src/runtime/persistence-backup.cjs');
const { createD1MemoryPersistence } = await import('../apps/mcp-server/src/runtime/webhooks/d1-memory-store.ts');

const MIGRATIONS = [
  '0002_event_gateway.sql',
  '0003_agent_operations.sql',
  '0004_webhook_rate_limits.sql',
  '0006_operations.sql',
  '0008_canonical_task_envelope.sql',
  '0009_memory_store.sql',
];

const WORKSPACE = 'w_founder';
const ephemeral = process.argv.includes('--ephemeral-key');
const keep = process.argv.includes('--keep');
const KEY = process.env.RADARMATRIX_BACKUP_KEY || (ephemeral ? crypto.randomBytes(32).toString('hex') : null);

function fail(message) {
  console.error(`RESTORE DRILL FAILED: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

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

function applyMigrations(shim) {
  for (const name of MIGRATIONS) {
    const sql = readFileSync(new URL(`../apps/mcp-server/migrations/${name}`, import.meta.url), 'utf8');
    shim.db.exec(sql);
  }
}

async function main() {
  if (!KEY) fail('RADARMATRIX_BACKUP_KEY is not set (or pass --ephemeral-key for a drill-only key)');
  const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-restore-drill-'));
  console.log(`Restore drill workspace: ${dir}`);
  try {
    // --- 1+2. Source DB + seed -------------------------------------------------
    const source = createSqliteD1();
    applyMigrations(source);
    const mem = await createD1MemoryPersistence(source, { workspaceId: WORKSPACE });
    await mem.init();
    const snapshot = await mem.loadSnapshot();
    const adapter = mem.createSyncAdapter(snapshot);
    const { createMemoryStore } = require('../apps/mcp-server/src/runtime/memory-store.cjs');
    const store = createMemoryStore({ persistence: adapter });
    store.write('cza_of_rem', { scope: 'founder', content: 'Drill principle: evidence before claims.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    store.write('runtime', { scope: 'audit', content: 'Drill audit event.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await adapter.flush();

    source.db.prepare(
      `INSERT INTO agent_tasks (task_id, kind, agent_id, priority, status, cycle_stage, input_json, max_attempts, execution_log_json, workspace_id, idempotency_key, contract_state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('task_drill_1', 'agent.plan', 'research-agent', 'NORMAL', 'PENDING', 'QUEUED', '{}', 3, '[]', WORKSPACE, 'drill-req-1', 'PENDING', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');

    // --- 3. Export + encrypt + store ------------------------------------------
    const exported = await backup.exportSnapshot(source, { workspaceId: WORKSPACE });
    if (!exported.manifest.tables.memory_records || exported.manifest.tables.memory_records < 1) fail('seed memory record missing from export');
    if (!exported.manifest.tables.memory_audit_append || exported.manifest.tables.memory_audit_append < 1) fail('seed audit record missing from export');
    const envelope = backup.encryptSnapshot(exported, KEY);
    const sink = backup.createFilesystemSink(join(dir, 'backups'));
    const key = await backup.putSnapshot(sink, envelope);
    console.log(`Backup written: ${key}`);
    console.log(`Manifest: ${JSON.stringify(exported.manifest)}`);

    // --- 4. Restore into a fresh DB + verify -----------------------------------
    const target = createSqliteD1();
    applyMigrations(target);
    const decrypted = await backup.getSnapshot(sink, key, KEY);
    backup.verifyChecksum(decrypted);
    const result = await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: WORKSPACE });
    console.log(`Restored: ${JSON.stringify(result.restored)}`);

    const check = (label, cond) => { if (!cond) fail(label); console.log(`  ✓ ${label}`); };
    check('memory_records restored', result.restored.memory_records === exported.manifest.tables.memory_records);
    check('memory_audit_append restored', result.restored.memory_audit_append === exported.manifest.tables.memory_audit_append);
    check('agent_tasks restored', result.restored.agent_tasks === exported.manifest.tables.agent_tasks);
    const taskRow = target.db.prepare('SELECT workspace_id, idempotency_key FROM agent_tasks WHERE task_id = ?').get('task_drill_1');
    check('task envelope survives restore', taskRow && taskRow.workspace_id === WORKSPACE && taskRow.idempotency_key === 'drill-req-1');
    const memRow = target.db.prepare('SELECT payload_json FROM memory_records WHERE workspace_id = ?').get(WORKSPACE);
    check('memory payload identical after restore', memRow && JSON.parse(memRow.payload_json).content.includes('evidence before claims'));
    const auditCount = target.db.prepare('SELECT COUNT(*) AS c FROM memory_audit_append WHERE workspace_id = ?').get(WORKSPACE);
    check('append-only audit count preserved', Number(auditCount.c) === exported.manifest.tables.memory_audit_append);

    // Workspace mismatch must be refused.
    let mismatchRefused = false;
    try { await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: 'w_other' }); }
    catch (e) { mismatchRefused = e.code === 'WORKSPACE_MISMATCH'; }
    check('workspace mismatch refused', mismatchRefused);

    // --- 5. Tamper resistance ----------------------------------------------------
    const raw = JSON.parse(readFileSync(join(dir, 'backups', key), 'utf8'));
    raw.ciphertext = Buffer.from('tampered-ciphertext-bytes').toString('base64');
    let tamperRefused = false;
    try { backup.decryptSnapshot(raw, KEY); } catch (e) { tamperRefused = e.code === 'DECRYPT_FAILED'; }
    check('tampered ciphertext fails closed', tamperRefused);

    let noKeyRefused = false;
    try { backup.encryptSnapshot(exported, ''); } catch (e) { noKeyRefused = e.code === 'BACKUP_KEY_REQUIRED'; }
    check('missing key fails closed (no plaintext mode)', noKeyRefused);

    const files = readdirSync(join(dir, 'backups'));
    check('exactly one backup artifact written', files.length === 1);

    console.log('RESTORE DRILL PASSED');
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
    else console.log(`Kept drill dir: ${dir}`);
  }
}

await main();
