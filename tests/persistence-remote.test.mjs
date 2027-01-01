/**
 * Remote Persistence Adapter Tests (Phase 3b)
 *
 * Verifies the wrangler-CLI remote path (persistence-remote.cjs +
 * backup-remote engine usage) WITHOUT Cloudflare credentials: a fake
 * `wrangler` executable backed by real on-disk SQLite databases stands in
 * for `wrangler d1 execute --remote --json` and `wrangler r2 object put/get`.
 * The fake is injected through the adapters' `run` seam, so production code
 * paths (SQL construction, literal quoting, JSON parsing, engine calls) are
 * the real ones — only the transport is substituted.
 *
 * Covers:
 *  - export remote D1 -> encrypt -> R2 sink -> decrypt -> restore remote D1
 *  - row counts, checksum and seeded envelope survive the remote round-trip
 *  - SQL literal quoting (apostrophes in content) cannot break out
 *  - missing database/bucket names fail closed before any CLI call
 *  - wrangler failure surfaces as RemotePersistenceError (never silent)
 *  - the operator CLI refuses restore without --confirm-restore and refuses
 *    a missing backup key (subprocess checks)
 *
 * This verifies adapter contracts + SQL generation. It does NOT verify
 * Cloudflare D1/R2 themselves — that is the founder-run staging drill.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const backup = require('../apps/mcp-server/src/runtime/persistence-backup.cjs');
const remote = require('../apps/mcp-server/src/runtime/persistence-remote.cjs');
const { createD1MemoryPersistence } = await import('../apps/mcp-server/src/runtime/webhooks/d1-memory-store.ts');

const MIGRATIONS = [
  '0002_event_gateway.sql',
  '0003_agent_operations.sql',
  '0004_webhook_rate_limits.sql',
  '0006_operations.sql',
  '0008_canonical_task_envelope.sql',
  '0009_memory_store.sql',
];
const KEY = crypto.randomBytes(32).toString('hex');
const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/**
 * Fake wrangler runner. `stores` maps database name -> DatabaseSync handle,
 * `objects` maps `${bucket}/${key}` -> string body. Mimics real wrangler:
 *   d1 execute <db> --remote --json --command <sql>  -> [{results, success, meta}]
 *   r2 object put <bucket>/<key> --file <path>
 *   r2 object get <bucket>/<key> --file <path>
 */
function createFakeWrangler({ databases = {}, objects = {} } = {}) {
  return function fakeRun(args) {
    if (args[0] === 'd1' && args[1] === 'execute') {
      const dbName = args[2];
      const db = databases[dbName];
      if (!db) throw new Error(`fake wrangler: unknown database ${dbName}`);
      const sql = args[args.indexOf('--command') + 1];
      const stmt = db.prepare(sql);
      const upper = sql.trim().toUpperCase();
      let results = [];
      let changes = 0;
      if (upper.startsWith('SELECT')) {
        results = stmt.all();
      } else {
        const r = stmt.run();
        changes = Number(r.changes);
      }
      return JSON.stringify([{ results, success: true, meta: { changes } }]);
    }
    if (args[0] === 'r2' && args[1] === 'object') {
      const target = args[3];
      const file = args[args.indexOf('--file') + 1];
      if (args[2] === 'put') {
        objects[target] = readFileSync(file, 'utf8');
        return '';
      }
      if (args[2] === 'get') {
        if (!(target in objects)) throw new Error(`fake wrangler: object not found ${target}`);
        writeFileSync(file, objects[target], 'utf8');
        return '';
      }
    }
    throw new Error(`fake wrangler: unsupported args ${args.join(' ')}`);
  };
}

function freshFileDb(dir, name) {
  const db = new DatabaseSync(join(dir, `${name}.sqlite`));
  db.exec('PRAGMA foreign_keys = ON;');
  for (const m of MIGRATIONS) {
    db.exec(readFileSync(new URL(`../apps/mcp-server/migrations/${m}`, import.meta.url), 'utf8'));
  }
  return db;
}

/** Wrap a raw DatabaseSync in the D1Binding shape the memory backend needs. */
function shimBinding(db) {
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...v) { values = v; return statement; },
      async run() { const r = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) { const row = db.prepare(sql).get(...values); if (!row) return null; return column ? row[column] : row; },
    };
    return statement;
  }
  return { prepare, async batch() { throw new Error('batch not implemented in shim'); }, async exec(sql) { db.exec(sql); } };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
    catch (error) { failed += 1; console.error(`  ✗ ${name}: ${error.message}`); }
  };

  const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-p3b-'));
  try {
    // Source "remote" DB, seeded through the real D1 memory backend.
    const sourceDb = freshFileDb(dir, 'radarmatrix-staging');
    const mem = await createD1MemoryPersistence(shimBinding(sourceDb), { workspaceId: 'w_founder' });
    await mem.init();
    const adapter = mem.createSyncAdapter(await mem.loadSnapshot());
    const { createMemoryStore } = require('../apps/mcp-server/src/runtime/memory-store.cjs');
    const store = createMemoryStore({ persistence: adapter });
    store.write('cza_of_rem', { scope: 'founder', content: "Founder's principle: evidence before claims.", provenance: 'VERIFIED', verifiedBy: 'owner' });
    store.write('runtime', { scope: 'audit', content: 'Remote drill audit.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
    await adapter.flush();
    sourceDb.prepare(
      `INSERT INTO agent_tasks (task_id, kind, agent_id, priority, status, cycle_stage, input_json, max_attempts, execution_log_json, workspace_id, idempotency_key, contract_state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('task_p3b_1', 'agent.plan', 'research-agent', 'NORMAL', 'PENDING', 'QUEUED', '{}', 3, '[]', 'w_founder', 'p3b-req-1', 'PENDING', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');

    const targetDb = freshFileDb(dir, 'radarmatrix-staging-scratch');
    const objects = {};
    const fakeRun = createFakeWrangler({
      databases: { 'radarmatrix-staging': sourceDb, 'radarmatrix-staging-scratch': targetDb },
      objects,
    });

    await checkAsync('R3b-1: remote export -> R2 -> restore round-trip preserves data', async () => {
      const source = remote.createWranglerD1({ database: 'radarmatrix-staging', run: fakeRun });
      const sink = remote.createWranglerR2Sink({ bucket: 'radarmatrix-artifacts-staging', run: fakeRun });
      const exported = await backup.exportSnapshot(source, { workspaceId: 'w_founder' });
      assert.ok(exported.manifest.tables.memory_records >= 1, 'memory exported');
      assert.ok(exported.manifest.tables.agent_tasks === 1, 'task exported');
      const envelope = backup.encryptSnapshot(exported, KEY);
      const objectKey = await backup.putSnapshot(sink, envelope);
      assert.ok(objectKey.startsWith('backups/radarmatrix-'), `object key shape: ${objectKey}`);
      const storedKey = `radarmatrix-artifacts-staging/${objectKey}`;
      assert.ok(storedKey in objects && objects[storedKey].includes('ciphertext'), 'ciphertext stored in R2 stand-in');
      assert.ok(!objects[storedKey].includes("Founder's principle"), 'no plaintext content in stored backup');

      const decrypted = await backup.getSnapshot(sink, objectKey, KEY);
      backup.verifyChecksum(decrypted);
      const target = remote.createWranglerD1({ database: 'radarmatrix-staging-scratch', run: fakeRun });
      const result = await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId: 'w_founder' });
      assert.equal(result.restored.memory_records, exported.manifest.tables.memory_records);
      assert.equal(result.restored.memory_audit_append, exported.manifest.tables.memory_audit_append);
      assert.equal(result.restored.agent_tasks, 1);
      const row = targetDb.prepare('SELECT workspace_id, idempotency_key FROM agent_tasks WHERE task_id = ?').get('task_p3b_1');
      assert.equal(row.workspace_id, 'w_founder');
      assert.equal(row.idempotency_key, 'p3b-req-1');
      const memRow = targetDb.prepare('SELECT payload_json FROM memory_records').get();
      assert.ok(JSON.parse(memRow.payload_json).content.includes("Founder's principle"), 'apostrophe content survives quoting round-trip');
    });

    await checkAsync('R3b-2: sqliteQuote escapes literals safely', async () => {
      assert.equal(remote.sqliteQuote("o'clock"), "'o''clock'");
      assert.equal(remote.sqliteQuote(null), 'NULL');
      assert.equal(remote.sqliteQuote(42), '42');
      assert.equal(remote.sqliteQuote(true), '1');
      assert.throws(() => remote.sqliteQuote(Number.NaN), (e) => e.code === 'UNSAFE_VALUE');
    });

    await checkAsync('R3b-3: missing database/bucket fail closed before any CLI call', async () => {
      let calls = 0;
      const countingRun = () => { calls += 1; return ''; };
      assert.throws(() => remote.createWranglerD1({ database: '', run: countingRun }), (e) => e.code === 'DATABASE_REQUIRED');
      assert.throws(() => remote.createWranglerR2Sink({ bucket: '', run: countingRun }), (e) => e.code === 'BUCKET_REQUIRED');
      assert.equal(calls, 0);
    });

    await checkAsync('R3b-4: wrangler failure surfaces as RemotePersistenceError, never silent', async () => {
      const failingRun = () => { const e = new Error('boom'); e.stderr = 'ERROR: not logged in'; throw Object.assign(e, { isRemote: true }); };
      // defaultRun wraps CLI errors; simulate by using the real wrapper shape:
      const wrapped = (args) => {
        try { return failingRun(args); }
        catch (err) {
          throw new remote.RemotePersistenceError('WRANGLER_FAILED', `wrangler failed: ${String(err.stderr || err.message).trim()}`);
        }
      };
      const db = remote.createWranglerD1({ database: 'radarmatrix-staging', run: wrapped });
      await assert.rejects(() => db.prepare('SELECT 1').all(), (e) => e.code === 'WRANGLER_FAILED');
      // unparseable wrangler output also fails closed
      const garbage = remote.createWranglerD1({ database: 'radarmatrix-staging', run: () => 'not json' });
      await assert.rejects(() => garbage.prepare('SELECT 1').all(), (e) => e.code === 'WRANGLER_OUTPUT_UNPARSEABLE');
    });

    await checkAsync('R3b-5: CLI refuses restore without --confirm-restore (subprocess)', async () => {
      const res = spawnSync('node', [join(REPO, 'scripts/backup-remote.mjs'), 'restore',
        '--bucket', 'b', '--key', 'backups/x.json', '--target-database', 't'],
        { encoding: 'utf8', env: { ...process.env, RADARMATRIX_BACKUP_KEY: KEY } });
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes('CONFIRMATION_REQUIRED'), `stderr: ${res.stderr}`);
    });

    await checkAsync('R3b-6: CLI fails closed without a backup key (subprocess)', async () => {
      const env = { ...process.env };
      delete env.RADARMATRIX_BACKUP_KEY;
      const res = spawnSync('node', [join(REPO, 'scripts/backup-remote.mjs'), 'export',
        '--database', 'radarmatrix-staging', '--bucket', 'b'],
        { encoding: 'utf8', env, cwd: join(REPO, 'apps/mcp-server') });
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes('BACKUP_KEY_REQUIRED'), `stderr: ${res.stderr}`);
    });

    await checkAsync('R3b-7: CLI drill refuses scratch == source (subprocess)', async () => {
      const res = spawnSync('node', [join(REPO, 'scripts/backup-remote.mjs'), 'drill',
        '--database', 'same', '--bucket', 'b', '--scratch-database', 'same'],
        { encoding: 'utf8', env: { ...process.env, RADARMATRIX_BACKUP_KEY: KEY } });
      assert.notEqual(res.status, 0);
      assert.ok(res.stderr.includes('SCRATCH_EQUALS_SOURCE'), `stderr: ${res.stderr}`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`Persistence remote (Phase 3b): ${passed} passed, ${failed} failed`);
  return { passed, failed };
}
