PRAGMA foreign_keys = ON;

-- RADARMatrix canonical task envelope (Phase 2).
--
-- Every interface references the same task record. These columns carry the
-- envelope defined in agent-loop.cjs (normalizeEnvelope): workspace
-- isolation, actor, context references, specialist, model, tool allowlist,
-- approval state and the idempotency key. Approval tokens are NEVER stored
-- here (M4 domain law 3); permissions are tool names, never grants.
--
-- All columns are nullable/additive: existing rows and the file-backed
-- queue remain valid. The partial unique index enforces M4 domain law 2
-- (scheduling is idempotent per (workspace_id, idempotency_key)) at the
-- storage layer for rows that carry a key.

ALTER TABLE agent_tasks ADD COLUMN workspace_id TEXT;
ALTER TABLE agent_tasks ADD COLUMN actor_id TEXT;
ALTER TABLE agent_tasks ADD COLUMN context_refs_json TEXT;
ALTER TABLE agent_tasks ADD COLUMN specialist_id TEXT;
ALTER TABLE agent_tasks ADD COLUMN model_provider_id TEXT;
ALTER TABLE agent_tasks ADD COLUMN model_id TEXT;
ALTER TABLE agent_tasks ADD COLUMN permissions_json TEXT;
ALTER TABLE agent_tasks ADD COLUMN approval_state TEXT;
ALTER TABLE agent_tasks ADD COLUMN idempotency_key TEXT;
ALTER TABLE agent_tasks ADD COLUMN contract_state TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS agent_tasks_idempotency_idx
  ON agent_tasks (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS agent_tasks_workspace_idx
  ON agent_tasks (workspace_id, status, created_at);
