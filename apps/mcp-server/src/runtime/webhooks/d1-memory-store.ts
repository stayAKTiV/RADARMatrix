/**
 * RADARMatrix D1 Memory Backend (Phase 3 persistence consolidation)
 *
 * Canonical production persistence for governed memory. Implements the same
 * { load, save } snapshot contract as the file backend
 * (memory-store-durable.cjs) against Cloudflare D1 (migration 0009), so the
 * policy engine in memory-store.cjs is unchanged: every access, provenance
 * and trace rule is still enforced there, never here.
 *
 * Async/sync seam: D1 is async; the memory-store persistence interface is
 * synchronous. Following the d1-task-queue precedent, this module preloads
 * the snapshot asynchronously (`createD1MemoryPersistence`), hands the policy
 * store an in-memory snapshot adapter for synchronous reads/writes during a
 * request, and persists every mutation back to D1 via `flush()` before the
 * caller acknowledges. `createDurableMemoryStoreOnD1` wires the whole stack.
 *
 * Durability rules (mirror memory-store-durable.cjs exactly):
 *   - Audit records (scope === 'audit') live in memory_audit_append and are
 *     append-only: save() refuses a snapshot that drops or alters an existing
 *     audit record (AUDIT_APPEND_ONLY), and SQL triggers refuse UPDATE/DELETE.
 *   - Every row is scoped by workspace_id; a backend instance only ever sees
 *     its own workspace (storage-layer isolation).
 *   - A newer schema_version fails closed (UNSUPPORTED_SCHEMA_VERSION).
 *   - No credentials or secrets are stored; records are governed content.
 */

import type { D1Binding } from "./d1-event-store.ts";
import { D1StoreError } from "./d1-event-store.ts";
import { createMemoryStore } from "../memory-store.cjs";
import eco from "../agent-ecosystem.cjs";

const SCHEMA_VERSION = 1;
const DEFAULT_WORKSPACE = "w_founder";

export class D1MemoryPersistenceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "D1MemoryPersistenceError";
    this.code = code;
  }
}

function parsePayload(json: string): Record<string, any> {
  try {
    return JSON.parse(json);
  } catch {
    throw new D1MemoryPersistenceError("CORRUPT_RECORD", "Memory record payload is not valid JSON");
  }
}

/**
 * Create a D1-backed persistence backend for one workspace.
 * Call `load()` once to pull the durable snapshot, then pass the returned
 * adapter to createMemoryStore; call `flush()` after mutations to persist.
 */
export async function createD1MemoryPersistence(
  db: D1Binding,
  { workspaceId = DEFAULT_WORKSPACE, now = () => new Date() }: { workspaceId?: string; now?: () => Date } = {},
) {
  if (!db || typeof db.prepare !== "function") {
    throw new D1MemoryPersistenceError("D1_BINDING_REQUIRED", "A D1 binding is required for durable memory");
  }
  if (typeof workspaceId !== "string" || workspaceId.trim().length === 0) {
    throw new D1MemoryPersistenceError("WORKSPACE_REQUIRED", "A workspaceId is required for durable memory");
  }
  const ws = workspaceId.trim();

  async function all(sql: string, ...values: unknown[]): Promise<Record<string, any>[]> {
    const result = await db.prepare(sql).bind(...values).all<Record<string, any>>();
    return result.results;
  }
  async function first(sql: string, ...values: unknown[]): Promise<Record<string, any> | null> {
    return db.prepare(sql).bind(...values).first<Record<string, any>>();
  }
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await db.prepare(sql).bind(...values).run();
  }

  /** Ensure the workspace meta row exists. Idempotent. */
  async function init(): Promise<void> {
    const existing = await first(
      "SELECT schema_version FROM memory_meta WHERE workspace_id = ?",
      ws,
    );
    if (existing) {
      const version = Number(existing.schema_version ?? 0);
      if (version > SCHEMA_VERSION) {
        throw new D1MemoryPersistenceError(
          "UNSUPPORTED_SCHEMA_VERSION",
          `Memory schemaVersion ${version} is newer than supported ${SCHEMA_VERSION}`,
        );
      }
      return;
    }
    await run(
      "INSERT INTO memory_meta (workspace_id, schema_version, sequence, updated_at) VALUES (?, ?, 0, ?)",
      ws, SCHEMA_VERSION, now().toISOString(),
    );
  }

  /** Load the full durable snapshot for this workspace. */
  async function loadSnapshot(): Promise<{ schemaVersion: number; sequence: number; records: Record<string, any>[] }> {
    const meta = await first(
      "SELECT schema_version, sequence FROM memory_meta WHERE workspace_id = ?",
      ws,
    );
    const version = meta ? Number(meta.schema_version ?? 0) : 0;
    if (version > SCHEMA_VERSION) {
      throw new D1MemoryPersistenceError(
        "UNSUPPORTED_SCHEMA_VERSION",
        `Memory schemaVersion ${version} is newer than supported ${SCHEMA_VERSION}`,
      );
    }
    const recordRows = await all(
      "SELECT payload_json FROM memory_records WHERE workspace_id = ? ORDER BY created_at, record_id",
      ws,
    );
    const auditRows = await all(
      "SELECT payload_json FROM memory_audit_append WHERE workspace_id = ? ORDER BY created_at, record_id",
      ws,
    );
    const records = [...recordRows.map((r) => parsePayload(r.payload_json)), ...auditRows.map((r) => parsePayload(r.payload_json))];
    const sequence = meta && Number.isInteger(Number(meta.sequence)) ? Number(meta.sequence) : records.length;
    return { schemaVersion: SCHEMA_VERSION, sequence, records };
  }

  /**
   * Persist a snapshot. Audit records are append-only: any audit record that
   * already exists must still be present and unchanged (AUDIT_APPEND_ONLY).
   * Non-audit records are upserted; records absent from the snapshot are
   * deleted (purgeExpired semantics), except audit rows which never are.
   */
  async function saveSnapshot(snapshot: { sequence: number; records: Record<string, any>[] }): Promise<void> {
    const incoming = snapshot.records || [];
    const incomingAudit = incoming.filter((r) => r.scope === "audit");
    const incomingById = new Map(incomingAudit.map((r) => [r.id, r]));

    const existingAudit = (await all(
      "SELECT record_id, payload_json FROM memory_audit_append WHERE workspace_id = ?",
      ws,
    )).map((r) => parsePayload(r.payload_json));
    const existingById = new Map(existingAudit.map((r) => [r.id, r]));
    for (const [id, record] of existingById.entries()) {
      const next = incomingById.get(id);
      if (!next) throw new D1MemoryPersistenceError("AUDIT_APPEND_ONLY", `Audit record ${id} cannot be removed`);
      if (JSON.stringify(next) !== JSON.stringify(record)) {
        throw new D1MemoryPersistenceError("AUDIT_APPEND_ONLY", `Audit record ${id} cannot be modified`);
      }
    }

    const stamp = now().toISOString();
    // Append new audit records (insert-only; triggers refuse mutation).
    for (const record of incomingAudit) {
      if (existingById.has(record.id)) continue;
      await run(
        "INSERT INTO memory_audit_append (workspace_id, record_id, created_at, payload_json) VALUES (?, ?, ?, ?)",
        ws, record.id, record.createdAt || stamp, JSON.stringify(record),
      );
    }
    // Upsert non-audit records.
    const nonAudit = incoming.filter((r) => r.scope !== "audit");
    for (const record of nonAudit) {
      await run(
        `INSERT INTO memory_records (workspace_id, record_id, scope, project_id, session_id, owner_agent_id, provenance, created_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, record_id) DO UPDATE SET
           scope = excluded.scope, project_id = excluded.project_id, session_id = excluded.session_id,
           owner_agent_id = excluded.owner_agent_id, provenance = excluded.provenance,
           created_at = excluded.created_at, payload_json = excluded.payload_json`,
        ws, record.id, record.scope, record.projectId ?? null, record.sessionId ?? null,
        record.ownerAgentId ?? null, record.provenance, record.createdAt || stamp, JSON.stringify(record),
      );
    }
    // Delete non-audit records that left the snapshot (purge). Audit rows are
    // never deleted here; the trigger refuses it regardless.
    const keepIds = new Set(nonAudit.map((r) => r.id));
    const existingRecords = await all(
      "SELECT record_id FROM memory_records WHERE workspace_id = ?",
      ws,
    );
    for (const row of existingRecords) {
      if (!keepIds.has(String(row.record_id))) {
        await run("DELETE FROM memory_records WHERE workspace_id = ? AND record_id = ?", ws, row.record_id);
      }
    }
    await run(
      `INSERT INTO memory_meta (workspace_id, schema_version, sequence, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id) DO UPDATE SET schema_version = excluded.schema_version,
         sequence = excluded.sequence, updated_at = excluded.updated_at`,
      ws, SCHEMA_VERSION, snapshot.sequence, stamp,
    );
  }

  /**
   * Synchronous adapter handed to createMemoryStore: load() returns the
   * preloaded snapshot; save() stages the latest snapshot for flush().
   * Mutations are durable only after flush() resolves.
   */
  function createSyncAdapter(initial: { schemaVersion: number; sequence: number; records: Record<string, any>[] }) {
    let staged = initial;
    return {
      load: () => staged,
      save: (snapshot: { sequence: number; records: Record<string, any>[] }) => {
        staged = { schemaVersion: SCHEMA_VERSION, sequence: snapshot.sequence, records: snapshot.records };
      },
      flush: async () => { await saveSnapshot(staged); },
      staged: () => staged,
    };
  }

  return { workspaceId: ws, schemaVersion: SCHEMA_VERSION, init, loadSnapshot, saveSnapshot, createSyncAdapter };
}

/**
 * Create a durable governed memory store on D1. Same policy surface as
 * createDurableMemoryStore (file), plus `flush()` which the caller must
 * await after writes in async compositions. Returns the memory store with
 * `persistence` (the D1 backend) and `flush` attached.
 */
export async function createDurableMemoryStoreOnD1(
  db: D1Binding,
  {
    workspaceId = DEFAULT_WORKSPACE,
    registry = eco.loadAgentRegistry(),
    auditLog = eco.createAuditLog(),
    now = () => new Date().toISOString(),
  }: { workspaceId?: string; registry?: any; auditLog?: any; now?: () => string } = {},
) {
  const persistence = await createD1MemoryPersistence(db, { workspaceId, now: () => new Date(now()) });
  await persistence.init();
  const snapshot = await persistence.loadSnapshot();
  const adapter = persistence.createSyncAdapter(snapshot);
  const store = createMemoryStore({ registry, auditLog, now, persistence: adapter });
  return {
    ...store,
    persistence,
    /** Persist the staged snapshot to D1. Await after every write batch. */
    flush: () => adapter.flush(),
  };
}

export { D1StoreError };
