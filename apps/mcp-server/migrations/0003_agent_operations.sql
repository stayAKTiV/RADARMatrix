PRAGMA foreign_keys = ON;

-- RADARMatrix Agent Operations — heartbeats, system alerts and founder
-- controls (directive: event-driven automation, Phase D).
--
-- Production design: D1 is the durable source of truth for operational
-- state so every Worker isolate sees the same heartbeats, alerts and
-- founder controls (emergency stop). File-backed CJS modules remain the
-- local development path; d1-operations.ts implements the same interfaces
-- asynchronously.
--
-- Apply with: wrangler d1 migrations apply <database> --remote

-- Agent/worker operational heartbeats. Reports ACTUAL state (operational
-- mode, current task, backlog, failures), never merely "process alive".
CREATE TABLE IF NOT EXISTS agent_heartbeats (
  agent_id TEXT PRIMARY KEY NOT NULL,
  operational_mode TEXT NOT NULL CHECK (operational_mode IN ('DISABLED','IDLE','MONITORING','READY','BUSY','WAITING_APPROVAL','DEGRADED','FAILED')),
  health_status TEXT NOT NULL,
  current_task_id TEXT,
  queue_backlog INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TEXT NOT NULL,
  last_successful_task_at TEXT,
  last_model_invocation_at TEXT,
  last_knowledge_refresh_at TEXT,
  integrations_json TEXT NOT NULL DEFAULT '[]',
  details_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_heartbeats_mode_idx
  ON agent_heartbeats (operational_mode, last_heartbeat_at);

-- Append-only system alerts (threshold crossings, founder notifications).
CREATE TABLE IF NOT EXISTS system_alerts (
  alert_id TEXT PRIMARY KEY NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  threshold_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS system_alerts_no_update
BEFORE UPDATE ON system_alerts
BEGIN
  SELECT RAISE(ABORT, 'system_alerts are append-only');
END;

CREATE TRIGGER IF NOT EXISTS system_alerts_no_delete
BEFORE DELETE ON system_alerts
BEGIN
  SELECT RAISE(ABORT, 'system_alerts are append-only');
END;

-- Founder controls: emergency stop, provider pauses, source disables.
-- Every mutation is authorised and audited by the caller; this table is the
-- durable shared state read by all Worker isolates.
CREATE TABLE IF NOT EXISTS system_controls (
  control_key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
