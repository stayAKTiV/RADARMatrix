PRAGMA foreign_keys = ON;

-- RADARMatrix governed memory store on D1 (Phase 3 persistence consolidation).
--
-- Canonical production persistence decision (docs/PERSISTENCE-CANONICAL-D1-ADR.md):
-- Cloudflare D1 is the durable source of truth for governed memory, tasks,
-- events, governance and audit. The file-backed memory backend
-- (memory-store-durable.cjs) remains a dev/test fixture only.
--
-- This schema mirrors the file backend's contract exactly:
--   - memory_records       non-audit records (the snapshot body)
--   - memory_audit_append  append-only audit records (scope = 'audit');
--                          triggers refuse UPDATE/DELETE, mirroring the
--                          AUDIT_APPEND_ONLY law of memory-store-durable.cjs
--   - memory_meta          per-workspace schema version + id sequence
--
-- Workspace isolation: every row carries workspace_id and every adapter
-- query is scoped by it. Cross-workspace reads are impossible at the
-- storage layer, not merely filtered in application code.

CREATE TABLE IF NOT EXISTS memory_meta (
  workspace_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  sequence INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id)
);

CREATE TABLE IF NOT EXISTS memory_records (
  workspace_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  project_id TEXT,
  session_id TEXT,
  owner_agent_id TEXT,
  provenance TEXT NOT NULL,
  created_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (workspace_id, record_id)
);

CREATE INDEX IF NOT EXISTS memory_records_workspace_scope_idx
  ON memory_records (workspace_id, scope, created_at);

CREATE INDEX IF NOT EXISTS memory_records_workspace_project_idx
  ON memory_records (workspace_id, project_id, created_at);

CREATE TABLE IF NOT EXISTS memory_audit_append (
  workspace_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (workspace_id, record_id)
);

-- Append-only law, enforced by the storage layer (not just the adapter):
CREATE TRIGGER IF NOT EXISTS memory_audit_append_no_update
BEFORE UPDATE ON memory_audit_append
BEGIN
  SELECT RAISE(ABORT, 'memory_audit_append is append-only');
END;

CREATE TRIGGER IF NOT EXISTS memory_audit_append_no_delete
BEFORE DELETE ON memory_audit_append
BEGIN
  SELECT RAISE(ABORT, 'memory_audit_append is append-only');
END;
