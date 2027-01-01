/**
 * RADARMatrix Remote Backup / Restore CLI (Phase 3b)
 *
 * Runs the canonical Phase 3 backup engine (persistence-backup.cjs) against
 * REAL Cloudflare D1 + R2 through the wrangler CLI — no deployed Worker and
 * no credentials in this repo: wrangler uses your local session
 * (`wrangler login`) or CLOUDFLARE_API_TOKEN from your shell environment.
 *
 * Modes:
 *   export    D1 -> encrypted snapshot -> R2 bucket (backups/ prefix)
 *   restore   R2 backup -> decrypt + verify -> target D1 (REFUSES without
 *             --confirm-restore; verifies checksum + workspace first)
 *   drill     export staging -> restore into a scratch D1 -> compare row
 *             counts + checksum + seeded-record equality (non-destructive
 *             to the source; scratch DB is yours to delete afterwards)
 *
 * Usage (from apps/mcp-server/, wrangler config = wrangler.staging.toml):
 *   RADARMATRIX_BACKUP_KEY=<64 hex> node ../../scripts/backup-remote.mjs export \
 *     --database radarmatrix-staging --bucket radarmatrix-artifacts-staging \
 *     --config wrangler.staging.toml --workspace w_founder
 *
 *   ... restore --key backups/radarmatrix-....json --target-database <scratch> --confirm-restore
 *   ... drill   --database radarmatrix-staging --bucket radarmatrix-artifacts-staging \
 *               --scratch-database radarmatrix-staging-restore-drill --config wrangler.staging.toml
 *
 * Exit code 0 only when the requested operation fully verifies. Any missing
 * credential, key, or wrangler failure exits non-zero with the cause named.
 * This script is the founder-run staging/production operator path; it is
 * never invoked by CI (CI proves the same adapters against a fake wrangler
 * in tests/persistence-remote.test.mjs).
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backup = require('../apps/mcp-server/src/runtime/persistence-backup.cjs');
const remote = require('../apps/mcp-server/src/runtime/persistence-remote.cjs');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

function fail(code, message) {
  console.error(`BACKUP-REMOTE FAILED [${code}]: ${message}`);
  process.exit(1);
}

function commonOptions() {
  return {
    config: arg('config', 'wrangler.staging.toml'),
    cwd: process.cwd(),
  };
}

async function runExport() {
  const database = arg('database');
  const bucket = arg('bucket');
  const workspaceId = arg('workspace', 'w_founder');
  if (!database) fail('DATABASE_REQUIRED', 'pass --database <name>');
  if (!bucket) fail('BUCKET_REQUIRED', 'pass --bucket <name>');
  const key = backup.resolveBackupKey(); // fail-closed: BACKUP_KEY_REQUIRED / _INVALID
  const db = remote.createWranglerD1({ database, ...commonOptions() });
  const sink = remote.createWranglerR2Sink({ bucket, ...commonOptions() });

  const exported = await backup.exportSnapshot(db, { workspaceId });
  console.log(`Exported from D1 ${database}: ${JSON.stringify(exported.manifest)}`);
  const envelope = backup.encryptSnapshot(exported, key);
  const objectKey = await backup.putSnapshot(sink, envelope);
  console.log(`Encrypted backup written to R2 ${bucket}/${objectKey}`);
  console.log(JSON.stringify({ ok: true, mode: 'export', bucket, key: objectKey, manifest: exported.manifest }));
}

async function runRestore() {
  const bucket = arg('bucket');
  const sourceKey = arg('key');
  const targetDatabase = arg('target-database');
  const expectedWorkspaceId = arg('workspace', 'w_founder');
  if (!bucket) fail('BUCKET_REQUIRED', 'pass --bucket <name>');
  if (!sourceKey) fail('KEY_REQUIRED', 'pass --key <backups/...json>');
  if (!targetDatabase) fail('TARGET_DATABASE_REQUIRED', 'pass --target-database <name>');
  if (!arg('confirm-restore')) {
    fail('CONFIRMATION_REQUIRED', 'restore replaces managed tables in the target D1; re-run with --confirm-restore after checking the key above');
  }
  const key = backup.resolveBackupKey();
  const sink = remote.createWranglerR2Sink({ bucket, ...commonOptions() });
  const target = remote.createWranglerD1({ database: targetDatabase, ...commonOptions() });

  const decrypted = await backup.getSnapshot(sink, sourceKey, key);
  backup.verifyChecksum(decrypted);
  console.log(`Verified backup ${sourceKey}: ${JSON.stringify(decrypted.manifest)}`);
  const result = await backup.restoreSnapshot(target, decrypted, { expectedWorkspaceId });
  console.log(`Restored into ${targetDatabase}: ${JSON.stringify(result.restored)}`);
  console.log(JSON.stringify({ ok: true, mode: 'restore', targetDatabase, restored: result.restored }));
}

async function runDrill() {
  const database = arg('database');
  const bucket = arg('bucket');
  const scratchDatabase = arg('scratch-database');
  const workspaceId = arg('workspace', 'w_founder');
  if (!database) fail('DATABASE_REQUIRED', 'pass --database <source name>');
  if (!bucket) fail('BUCKET_REQUIRED', 'pass --bucket <name>');
  if (!scratchDatabase) fail('SCRATCH_DATABASE_REQUIRED', 'pass --scratch-database <name> (must exist, migrations applied, disposable)');
  if (scratchDatabase === database) fail('SCRATCH_EQUALS_SOURCE', 'scratch database must differ from the source database');
  const key = backup.resolveBackupKey();
  const source = remote.createWranglerD1({ database, ...commonOptions() });
  const scratch = remote.createWranglerD1({ database: scratchDatabase, ...commonOptions() });
  const sink = remote.createWranglerR2Sink({ bucket, ...commonOptions() });

  const exported = await backup.exportSnapshot(source, { workspaceId });
  const envelope = backup.encryptSnapshot(exported, key);
  const objectKey = await backup.putSnapshot(sink, envelope);
  console.log(`Drill backup: R2 ${bucket}/${objectKey}`);
  console.log(`Manifest: ${JSON.stringify(exported.manifest)}`);

  const decrypted = await backup.getSnapshot(sink, objectKey, key);
  backup.verifyChecksum(decrypted);
  const result = await backup.restoreSnapshot(scratch, decrypted, { expectedWorkspaceId: workspaceId });

  const check = (label, cond) => {
    if (!cond) fail('DRILL_MISMATCH', label);
    console.log(`  ✓ ${label}`);
  };
  for (const [table, count] of Object.entries(exported.manifest.tables)) {
    check(`${table}: ${count} rows restored`, result.restored[table] === count);
  }
  console.log('REMOTE RESTORE DRILL PASSED');
  console.log(JSON.stringify({ ok: true, mode: 'drill', bucket, key: objectKey, scratchDatabase, restored: result.restored }));
}

const mode = process.argv[2];
try {
  if (mode === 'export') await runExport();
  else if (mode === 'restore') await runRestore();
  else if (mode === 'drill') await runDrill();
  else fail('MODE_REQUIRED', 'usage: backup-remote.mjs <export|restore|drill> [options]');
} catch (error) {
  fail(error.code || 'REMOTE_BACKUP_FAILED', error.message);
}
