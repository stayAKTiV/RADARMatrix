PRAGMA foreign_keys = ON;

-- RADARMatrix Data-Metrics Tutoring Engine — daily learning loop state.
--
-- Every daily cycle is idempotent: tutoring_cycles is keyed by cycle_id
-- (tutor_YYYY-MM-DD), so a retry or duplicate trigger returns the existing
-- cycle and never duplicates sources, lessons or metrics.

CREATE TABLE IF NOT EXISTS tutoring_sources (
  source_id TEXT PRIMARY KEY NOT NULL,
  url TEXT,
  title TEXT,
  kind TEXT NOT NULL,
  trust TEXT NOT NULL CHECK (trust IN ('FOUNDER','PRIMARY','SECONDARY','UNVERIFIED')),
  origin TEXT NOT NULL CHECK (origin IN ('founder','engine')),
  topics_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tutoring_cycles (
  cycle_id TEXT PRIMARY KEY NOT NULL,
  day TEXT NOT NULL,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  next_queries_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tutoring_lessons (
  cycle_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  department_id TEXT,
  status TEXT NOT NULL,
  skill_ids_json TEXT NOT NULL DEFAULT '[]',
  source_ids_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  gaps_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  PRIMARY KEY (cycle_id, agent_id)
);

CREATE INDEX IF NOT EXISTS tutoring_lessons_agent_idx ON tutoring_lessons (agent_id, created_at);
