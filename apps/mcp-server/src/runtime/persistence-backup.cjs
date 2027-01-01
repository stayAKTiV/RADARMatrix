'use strict';

/**
 * RADARMatrix D1 Backup & Restore Engine (Phase 3 persistence consolidation)
 *
 * Canonical backup path for the D1-canonical production architecture
 * (docs/PERSISTENCE-CANONICAL-D1-ADR.md):
 *
 *   exportSnapshot(db)   -> full table dump + checksummed manifest
 *   encryptSnapshot()    -> AES-256-GCM envelope (key from env or injected)
 *   putSnapshot(sink)    -> R2 (Worker binding) or local directory (CLI/drill)
 *   restoreSnapshot(db)  -> verify checksum, wipe managed tables, reinsert
 *
 * Safety rules (do not relax):
 *   - Encryption is mandatory. Without a valid 32-byte key the export fails
 *     closed (BACKUP_KEY_REQUIRED); there is no plaintext backup mode.
 *   - The manifest carries only counts + SHA-256 checksum + timestamps:
 *     never secrets, never row contents.
 *   - Restore verifies the checksum BEFORE touching the target database and
 *     refuses a workspace mismatch (WORKSPACE_MISMATCH). A tampered or
 *     truncated backup fails closed (CHECKSUM_MISMATCH / DECRYPT_FAILED).
 *   - Restore replaces only the managed tables below, in dependency order.
 *
 * The sink interface ({ put(key, body), get(key) }) is satisfied by a
 * Cloudflare R2 binding in the Worker and by a filesystem directory in the
 * restore drill, so the same engine runs in both places.
 */

const crypto = require('node:crypto');
const { readFileSync, writeFileSync, mkdirSync, existsSync } = require('node:fs');
const { dirname, join } = require('node:path');

const BACKUP_FORMAT = 'radarmatrix-d1-backup';
const BACKUP_FORMAT_VERSION = 1;
const CIPHER = 'aes-256-gcm';

/**
 * Managed tables, in restore order (parents before children where FKs exist).
 * Only these tables are exported/restored; sqlite_sequence and ad-hoc tables
 * are never touched.
 */
const MANAGED_TABLES = [
  'memory_meta',
  'memory_records',
  'memory_audit_append',
  'agent_tasks',
  'agent_task_events',
  'webhook_events',
  'webhook_event_status_history',
  'webhook_deliveries',
  'webhook_audit_chain',
  'idempotency_keys',
  'governance_decisions',
  'operations_schedules',
  'tutoring_sessions',
  'continuous_operations_state',
];

class BackupError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
    this.status = status;
  }
}

/** Resolve a 32-byte backup key from an explicit value or the environment. */
function resolveBackupKey(key) {
  const raw = key ?? process.env.RADARMATRIX_BACKUP_KEY;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new BackupError('BACKUP_KEY_REQUIRED', 'A backup encryption key is required (RADARMATRIX_BACKUP_KEY); plaintext backups are refused');
  }
  const trimmed = raw.trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) buf = Buffer.from(trimmed, 'hex');
  else {
    try { buf = Buffer.from(trimmed, 'base64'); } catch { buf = null; }
  }
  if (!buf || buf.length !== 32) {
    throw new BackupError('BACKUP_KEY_INVALID', 'Backup key must decode to exactly 32 bytes (64 hex chars or base64)');
  }
  return buf;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function tableExists(db, name) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return Boolean(row);
}

/**
 * Export every managed table present in the database.
 * Works against a D1Binding-shaped object ({ prepare }) — including the
 * node:sqlite shim used by the restore drill.
 */
async function exportSnapshot(db, { workspaceId = null, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new BackupError('D1_BINDING_REQUIRED', 'A D1 binding is required to export a backup');
  }
  const tables = {};
  const present = [];
  for (const name of MANAGED_TABLES) {
    let exists = false;
    try {
      const probe = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(name);
      const row = typeof probe.get === 'function' ? probe.get() : (await probe.first());
      exists = Boolean(row);
    } catch { exists = false; }
    if (!exists) continue;
    present.push(name);
    const stmt = db.prepare(`SELECT * FROM "${name}"`);
    let rows;
    // D1 statements resolve { results }; raw node:sqlite statements return
    // the rows array synchronously. Handle both shapes.
    const maybe = stmt.all();
    const result = maybe && typeof maybe.then === 'function' ? await maybe : maybe;
    rows = Array.isArray(result) ? result : (result.results || []);
    if (!Array.isArray(rows)) {
      throw new BackupError('EXPORT_FAILED', `Unexpected row shape for table ${name}`);
    }
    tables[name] = rows.map((r) => ({ ...r }));
  }
  const canonical = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_FORMAT_VERSION, workspaceId, tables });
  const manifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: now().toISOString(),
    workspaceId,
    tables: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    checksumSha256: sha256(canonical),
  };
  return { manifest, tables, canonical };
}

function encryptSnapshot(snapshot, key) {
  const buf = resolveBackupKey(key);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER, buf, iv);
  const plaintext = Buffer.from(JSON.stringify({ manifest: snapshot.manifest, tables: snapshot.tables }), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    cipher: CIPHER,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function decryptSnapshot(envelope, key) {
  const buf = resolveBackupKey(key);
  if (!envelope || envelope.format !== BACKUP_FORMAT || envelope.formatVersion !== BACKUP_FORMAT_VERSION || envelope.cipher !== CIPHER) {
    throw new BackupError('UNSUPPORTED_BACKUP_FORMAT', 'Backup envelope format is not supported');
  }
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv(CIPHER, buf, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
  } catch {
    throw new BackupError('DECRYPT_FAILED', 'Backup decryption failed (wrong key or tampered ciphertext)');
  }
  let parsed;
  try { parsed = JSON.parse(plaintext.toString('utf8')); }
  catch { throw new BackupError('DECRYPT_FAILED', 'Decrypted backup is not valid JSON'); }
  return parsed;
}

function verifyChecksum({ manifest, tables }) {
  const canonical = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_FORMAT_VERSION, workspaceId: manifest.workspaceId, tables });
  if (sha256(canonical) !== manifest.checksumSha256) {
    throw new BackupError('CHECKSUM_MISMATCH', 'Backup checksum mismatch; refusing to restore a tampered snapshot');
  }
  for (const [name, count] of Object.entries(manifest.tables)) {
    if (!Array.isArray(tables[name]) || tables[name].length !== count) {
      throw new BackupError('CHECKSUM_MISMATCH', `Backup row count mismatch for table ${name}`);
    }
  }
  return true;
}

/** Insert one row using its own column names; values bound, never interpolated. */
async function insertRow(db, table, row) {
  const cols = Object.keys(row);
  if (cols.length === 0) return;
  const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  const stmt = db.prepare(sql).bind(...cols.map((c) => row[c]));
  if (typeof stmt.run === 'function') {
    const r = stmt.run();
    if (r && typeof r.then === 'function') await r;
  }
}

/**
 * Restore a decrypted snapshot into a target database.
 * Verifies checksum + workspace BEFORE deleting anything. Replaces only
 * managed tables that exist in both the snapshot and the target schema.
 */
async function restoreSnapshot(db, decrypted, { expectedWorkspaceId = null, dryRun = false } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new BackupError('D1_BINDING_REQUIRED', 'A D1 binding is required to restore a backup');
  }
  const { manifest, tables } = decrypted;
  verifyChecksum(decrypted);
  if (expectedWorkspaceId !== null && manifest.workspaceId !== null && manifest.workspaceId !== expectedWorkspaceId) {
    throw new BackupError('WORKSPACE_MISMATCH', `Backup belongs to workspace ${manifest.workspaceId}, not ${expectedWorkspaceId}`);
  }
  const restored = {};
  const skipped = [];
  const target = [];
  for (const name of MANAGED_TABLES) {
    if (!(name in tables)) continue;
    let exists = false;
    try {
      const probe = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(name);
      const row = typeof probe.get === 'function' ? probe.get() : (await probe.first());
      exists = Boolean(row);
    } catch { exists = false; }
    if (!exists) { skipped.push(name); continue; }
    target.push(name);
  }
  if (dryRun) {
    for (const name of target) restored[name] = tables[name].length;
    return { dryRun: true, restored, skipped, manifest };
  }
  // Children before parents on delete (FK-safe order = reverse restore order).
  for (const name of [...target].reverse()) {
    const stmt = db.prepare(`DELETE FROM "${name}"`);
    if (typeof stmt.run === 'function') { const r = stmt.run(); if (r && typeof r.then === 'function') await r; }
  }
  for (const name of target) {
    let count = 0;
    for (const row of tables[name]) { await insertRow(db, name, row); count += 1; }
    restored[name] = count;
  }
  return { dryRun: false, restored, skipped, manifest };
}

/** Local-directory sink (CLI + restore drill). R2 bindings satisfy the same shape. */
function createFilesystemSink(dir) {
  return {
    async put(key, body) {
      const path = join(dir, key);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    },
    async get(key) {
      const path = join(dir, key);
      if (!existsSync(path)) return null;
      return readFileSync(path, 'utf8');
    },
  };
}

async function putSnapshot(sink, envelope, { prefix = 'backups' } = {}) {
  if (!sink || typeof sink.put !== 'function') throw new BackupError('SINK_REQUIRED', 'A backup sink with put(key, body) is required');
  const key = `${prefix}/radarmatrix-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  await sink.put(key, JSON.stringify(envelope));
  return key;
}

async function getSnapshot(sink, key, backupKey) {
  if (!sink || typeof sink.get !== 'function') throw new BackupError('SINK_REQUIRED', 'A backup sink with get(key) is required');
  const raw = await sink.get(key);
  if (raw === null || raw === undefined) throw new BackupError('BACKUP_NOT_FOUND', `No backup at key ${key}`);
  const envelope = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return decryptSnapshot(envelope, backupKey);
}

module.exports = {
  BackupError,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  MANAGED_TABLES,
  resolveBackupKey,
  exportSnapshot,
  encryptSnapshot,
  decryptSnapshot,
  verifyChecksum,
  restoreSnapshot,
  createFilesystemSink,
  putSnapshot,
  getSnapshot,
};
