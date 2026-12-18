'use strict';

/**
 * RADARMatrix Durable Memory Backend (Phase 2 — memory and knowledge architecture)
 *
 * A file-backed persistence layer behind the SAME interface as the in-memory
 * governed memory store (memory-store.cjs). It adds no new policy logic: every
 * access rule, provenance rule and trace rule is enforced by memory-store.cjs.
 *
 * Storage choice: a local JSON snapshot written atomically (temp file + rename),
 * the same convention already used by workspace-store.mjs. No new external
 * service, no paid infrastructure, no new dependency.
 *
 * Layout under the data directory:
 *   memory.json        snapshot: { schemaVersion, sequence, records[] }
 *   memory.audit.ndjson append-only audit record log (one JSON object per line)
 *
 * Durability rules:
 *   - Audit records (scope === 'audit') are APPEND-ONLY. They are written to
 *     memory.audit.ndjson and are never rewritten or removed by a save or a
 *     purge. save() refuses a snapshot that drops or alters an existing audit
 *     record.
 *   - Initialization is explicit: init() creates the directory and an empty
 *     snapshot when absent. A corrupt snapshot fails closed (throws) rather
 *     than silently starting empty.
 *   - Migration: a snapshot with an older schemaVersion is upgraded in place
 *     (currently only v1 exists; unknown/newer versions fail closed).
 */

const { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, appendFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { createMemoryStore } = require('./memory-store.cjs');
const eco = require('./agent-ecosystem.cjs');

const SCHEMA_VERSION = 1;

class MemoryPersistenceError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'MemoryPersistenceError';
    this.code = code;
    this.status = status;
  }
}

function snapshotPath(dataDir) {
  return resolve(dataDir, 'memory.json');
}

function auditLogPath(dataDir) {
  return resolve(dataDir, 'memory.audit.ndjson');
}

function readAuditLog(file) {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { throw new MemoryPersistenceError('CORRUPT_AUDIT_LOG', `Corrupt audit log line in ${file}`); }
  }
  return out;
}

/**
 * Create a file-backed persistence backend for the memory store.
 * @param {object} options
 * @param {string} options.dataDir directory holding memory.json and memory.audit.ndjson
 */
function createFilePersistence({ dataDir } = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim().length === 0) {
    throw new MemoryPersistenceError('DATA_DIR_REQUIRED', 'A dataDir is required for durable memory');
  }
  const dir = resolve(dataDir);
  const snapFile = snapshotPath(dir);
  const auditFile = auditLogPath(dir);

  /** Create the directory and an empty snapshot when absent. Idempotent. */
  function init() {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(snapFile)) {
      writeAtomic(snapFile, { schemaVersion: SCHEMA_VERSION, sequence: 0, records: [] });
    }
    if (!existsSync(auditFile)) writeFileSync(auditFile, '', 'utf8');
    return { dataDir: dir, snapshot: snapFile, auditLog: auditFile, schemaVersion: SCHEMA_VERSION };
  }

  function writeAtomic(file, value) {
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8');
    renameSync(temporary, file);
  }

  /** Load the snapshot, merging the append-only audit log. Fails closed on corruption. */
  function load() {
    if (!existsSync(snapFile)) return { schemaVersion: SCHEMA_VERSION, sequence: 0, records: [] };
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(snapFile, 'utf8'));
    } catch (error) {
      throw new MemoryPersistenceError('CORRUPT_SNAPSHOT', `Memory snapshot is not valid JSON: ${error.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
      throw new MemoryPersistenceError('CORRUPT_SNAPSHOT', 'Memory snapshot is malformed');
    }
    const version = parsed.schemaVersion ?? 0;
    if (version > SCHEMA_VERSION) {
      throw new MemoryPersistenceError('UNSUPPORTED_SCHEMA_VERSION', `Memory snapshot schemaVersion ${version} is newer than supported ${SCHEMA_VERSION}`);
    }
    // Migration: v0 (no schemaVersion) -> v1 is structurally identical.
    const migrated = version < SCHEMA_VERSION;
    const records = parsed.records.slice();
    const byId = new Map(records.map((r) => [r.id, r]));
    for (const auditRecord of readAuditLog(auditFile)) {
      if (!byId.has(auditRecord.id)) { records.push(auditRecord); byId.set(auditRecord.id, auditRecord); }
    }
    const snapshot = { schemaVersion: SCHEMA_VERSION, sequence: Number.isInteger(parsed.sequence) ? parsed.sequence : records.length, records };
    if (migrated) writeAtomic(snapFile, { schemaVersion: SCHEMA_VERSION, sequence: snapshot.sequence, records: records.filter((r) => r.scope !== 'audit') });
    return snapshot;
  }

  /**
   * Persist a snapshot. Audit records are append-only: any audit record that
   * already exists must still be present and unchanged, and new audit records
   * are appended to the audit log rather than rewritten.
   */
  function save(snapshot) {
    const existingAudit = readAuditLog(auditFile);
    const existingById = new Map(existingAudit.map((r) => [r.id, r]));
    const incomingAudit = (snapshot.records || []).filter((r) => r.scope === 'audit');
    const incomingById = new Map(incomingAudit.map((r) => [r.id, r]));
    for (const [id, record] of existingById.entries()) {
      const next = incomingById.get(id);
      if (!next) throw new MemoryPersistenceError('AUDIT_APPEND_ONLY', `Audit record ${id} cannot be removed`);
      if (JSON.stringify(next) !== JSON.stringify(record)) throw new MemoryPersistenceError('AUDIT_APPEND_ONLY', `Audit record ${id} cannot be modified`);
    }
    const newAudit = incomingAudit.filter((r) => !existingById.has(r.id));
    if (newAudit.length > 0) {
      appendFileSync(auditFile, newAudit.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    }
    const nonAudit = (snapshot.records || []).filter((r) => r.scope !== 'audit');
    writeAtomic(snapFile, { schemaVersion: SCHEMA_VERSION, sequence: snapshot.sequence, records: nonAudit });
  }

  return { init, load, save, dataDir: dir, snapshotPath: snapFile, auditLogPath: auditFile };
}

/**
 * Create a durable governed memory store. Same interface as createMemoryStore,
 * backed by a file snapshot that survives re-instantiation.
 */
function createDurableMemoryStore({ dataDir, registry = eco.loadAgentRegistry(), auditLog = eco.createAuditLog(), now = () => new Date().toISOString() } = {}) {
  const persistence = createFilePersistence({ dataDir });
  persistence.init();
  const store = createMemoryStore({ registry, auditLog, now, persistence });
  return { ...store, persistence };
}

module.exports = {
  MemoryPersistenceError,
  SCHEMA_VERSION,
  createFilePersistence,
  createDurableMemoryStore,
};
