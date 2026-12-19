PRAGMA foreign_keys = ON;

-- RADARMatrix Continuous Operations (directive: Phase G) — incident history
-- and idempotent scheduled health-check runs.
--
-- Every scheduled job must be idempotent and observable:
--   - health_check_runs is keyed by run_id, so re-running the same scheduled
--     slot (retry, duplicate trigger) returns the existing run instead of
--     duplicating work or alerts.
--   - operational_incidents is the durable incident history: opened on a
--     CRITICAL health evaluation, acknowledged/resolved by an authorised
--     actor, never deleted.

CREATE TABLE IF NOT EXISTS health_check_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OK','DEGRADED','CRITICAL','UNKNOWN')),
  alerts_count INTEGER NOT NULL DEFAULT 0,
  unknown_metrics_json TEXT NOT NULL DEFAULT '[]',
  details_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS health_check_runs_completed_idx
  ON health_check_runs (completed_at);

CREATE TABLE IF NOT EXISTS operational_incidents (
  incident_id TEXT PRIMARY KEY NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  opened_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);

CREATE INDEX IF NOT EXISTS operational_incidents_status_idx
  ON operational_incidents (status, opened_at);

CREATE TRIGGER IF NOT EXISTS operational_incidents_no_delete
BEFORE DELETE ON operational_incidents
BEGIN
  SELECT RAISE(ABORT, 'operational_incidents are append-only history');
END;
