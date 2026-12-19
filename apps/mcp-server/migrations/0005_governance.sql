PRAGMA foreign_keys = ON;

-- RADARMatrix Governance — durable Integration Gateway state, assignments,
-- audit and Project Binding records (directive: Phase D).
--
-- In-memory Maps are no longer the production source of truth: every
-- lifecycle transition, assignment grant/revocation and project binding is
-- persisted here. Credential VALUES are never stored — only env-var names.

CREATE TABLE IF NOT EXISTS integration_state (
  integration_id TEXT PRIMARY KEY NOT NULL,
  provider TEXT,
  category TEXT,
  lifecycle_state TEXT NOT NULL,
  connection_state TEXT NOT NULL DEFAULT 'UNKNOWN',
  credential_refs_json TEXT NOT NULL DEFAULT '[]',
  supported_actions_json TEXT NOT NULL DEFAULT '[]',
  last_health_check TEXT,
  last_health_result_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_assignments (
  integration_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('project','department','agent')),
  target_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  granted_by TEXT,
  granted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (integration_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS integration_audit (
  audit_id TEXT PRIMARY KEY NOT NULL,
  integration_id TEXT,
  event TEXT NOT NULL,
  actor TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS integration_audit_integration_idx
  ON integration_audit (integration_id, created_at);

CREATE TABLE IF NOT EXISTS project_bindings (
  project_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  domain TEXT,
  status TEXT NOT NULL,
  record_json TEXT NOT NULL,
  validation_report_json TEXT,
  capability_profile_json TEXT,
  approval_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_audit (
  audit_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT,
  event TEXT NOT NULL,
  actor TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS project_audit_project_idx
  ON project_audit (project_id, created_at);
