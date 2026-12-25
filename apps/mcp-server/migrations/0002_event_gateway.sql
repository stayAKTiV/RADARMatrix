PRAGMA foreign_keys = ON;

-- RADARMatrix Event Gateway — durable event ledger, agent tasks, delivery
-- attempts, dead letters and schedules (directive: event-driven automation).
--
-- Production design: D1 is the durable source of truth. Queue messages are
-- delivery mechanisms, never the only record of work. The file-backed
-- stores under src/runtime/webhooks/ and task-queue.cjs remain the local
-- development and unit-test path; the D1 adapters under
-- src/runtime/webhooks/d1-*.ts implement the same interfaces asynchronously.
--
-- Apply with: wrangler d1 migrations apply <database> --remote
-- (or --local for local development). Resources are NOT provisioned by this
-- file; see docs/event-gateway-setup.md.

-- ---------------------------------------------------------------------------
-- Webhook event ledger. Sensitive provider payloads are NEVER stored here:
-- only a sha256 payload reference and a safe routing summary.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  delivery_id TEXT,
  event_type TEXT NOT NULL,
  category TEXT,
  workspace_id TEXT,
  project_id TEXT,
  source_account_id TEXT,
  correlation_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  priority TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  processing_status TEXT NOT NULL,
  status TEXT NOT NULL,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  payload_reference_json TEXT NOT NULL,
  payload_summary_json TEXT,
  status_history_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, delivery_id)
);

CREATE INDEX IF NOT EXISTS webhook_events_status_idx
  ON webhook_events (status, received_at);

CREATE INDEX IF NOT EXISTS webhook_events_project_idx
  ON webhook_events (project_id, received_at);

-- Durable deduplication: a duplicated webhook never creates a duplicated
-- agent task, including across worker restarts.
CREATE TABLE IF NOT EXISTS webhook_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  delivery_id TEXT,
  event_id TEXT,
  first_seen_at TEXT NOT NULL
);

-- Append-only, hash-chained security audit for the webhook pipeline.
-- Secrets, tokens, signatures and raw payloads are never written.
CREATE TABLE IF NOT EXISTS webhook_audit_events (
  audit_id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  provider TEXT,
  event_id TEXT,
  actor_id TEXT,
  outcome TEXT,
  details_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS webhook_audit_events_no_update
BEFORE UPDATE ON webhook_audit_events
BEGIN
  SELECT RAISE(ABORT, 'webhook_audit_events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS webhook_audit_events_no_delete
BEFORE DELETE ON webhook_audit_events
BEGIN
  SELECT RAISE(ABORT, 'webhook_audit_events are append-only');
END;

-- ---------------------------------------------------------------------------
-- Agent tasks. Mirrors the task-queue.cjs lifecycle (QUEUED, RUNNING,
-- RETRYABLE, APPROVAL_WAITING, COMPLETED, FAILED, DEAD_LETTER, ...) with
-- leases, checkpoints, bounded retries and a dead-letter path.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_tasks (
  task_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  agent_id TEXT,
  event_id TEXT REFERENCES webhook_events(event_id),
  project_id TEXT,
  department_id TEXT,
  priority TEXT NOT NULL,
  status TEXT NOT NULL,
  cycle_stage TEXT NOT NULL,
  input_json TEXT NOT NULL,
  resolution_json TEXT,
  collaboration_json TEXT,
  result_json TEXT,
  verification_json TEXT,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  approval_json TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  lease_worker_id TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  checkpoint_json TEXT,
  last_error_json TEXT,
  last_transition_reason TEXT,
  started_at TEXT,
  completed_at TEXT,
  cycle_updated_at TEXT,
  execution_log_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_tasks_due_idx
  ON agent_tasks (status, priority, created_at);

CREATE INDEX IF NOT EXISTS agent_tasks_lease_idx
  ON agent_tasks (status, lease_expires_at);

CREATE INDEX IF NOT EXISTS agent_tasks_event_idx
  ON agent_tasks (event_id);

-- Append-only task history (one row per execution-log event).
CREATE TABLE IF NOT EXISTS agent_task_events (
  task_event_id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES agent_tasks(task_id),
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  event TEXT NOT NULL,
  at TEXT NOT NULL,
  details_json TEXT NOT NULL,
  UNIQUE (task_id, sequence)
);

CREATE TRIGGER IF NOT EXISTS agent_task_events_no_update
BEFORE UPDATE ON agent_task_events
BEGIN
  SELECT RAISE(ABORT, 'agent_task_events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS agent_task_events_no_delete
BEFORE DELETE ON agent_task_events
BEGIN
  SELECT RAISE(ABORT, 'agent_task_events are append-only');
END;

-- Queue dispatch / acknowledgement / retry tracking per event.
CREATE TABLE IF NOT EXISTS webhook_delivery_attempts (
  attempt_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES webhook_events(event_id),
  task_id TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  attempted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS webhook_delivery_attempts_event_idx
  ON webhook_delivery_attempts (event_id, attempted_at);

-- Exhausted or permanently failed tasks are preserved, never lost.
CREATE TABLE IF NOT EXISTS agent_dead_letters (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES agent_tasks(task_id),
  reason TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  recovery_status TEXT NOT NULL DEFAULT 'HELD',
  recovered_at TEXT
);

-- Recurring jobs. The production scheduler is Cloudflare scheduled events;
-- this table is the durable definition and next-run record.
CREATE TABLE IF NOT EXISTS agent_schedules (
  schedule_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  project_id TEXT,
  department_id TEXT,
  expression TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  next_run_at TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  owner TEXT,
  last_run_at TEXT,
  last_outcome TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_schedules_due_idx
  ON agent_schedules (enabled, next_run_at);
