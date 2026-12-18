PRAGMA foreign_keys = ON;

-- RADARMatrix Event Gateway — shared durable webhook rate limiting
-- (directive: distributed protection).
--
-- Replaces the isolate-local in-memory rate-limit Map as the production
-- source of truth. Every Worker isolate increments the same row, so the
-- per-provider/per-issuer limit is enforced across the whole deployment.
-- A row is one fixed window: (bucket_key, window_start_ms) -> count.
CREATE TABLE IF NOT EXISTS webhook_rate_limits (
  bucket_key TEXT NOT NULL,
  window_start_ms INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bucket_key, window_start_ms)
);

CREATE INDEX IF NOT EXISTS webhook_rate_limits_window_idx
  ON webhook_rate_limits (window_start_ms);
