-- RADARMatrix 002: durable memory and decision records.
-- Mirrors the JSON WorkspaceStore shapes (addMemory / searchMemories /
-- addDecision / listDecisions / deleteMemory) so the Supabase store and the
-- local store expose the same four operations.

create table if not exists public.memories (
  id text primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  kind text not null default 'note',
  text text not null check (length(btrim(text)) > 0),
  source text not null default 'operator',
  provenance jsonb not null default '{}',
  tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.decisions (
  id text primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  action text not null default 'decision',
  reason text not null default '',
  source text not null default 'operator',
  provenance jsonb not null default '{}',
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_memories_workspace_created on public.memories (workspace_id, created_at desc) where deleted_at is null;
create index if not exists idx_memories_workspace_kind on public.memories (workspace_id, kind) where deleted_at is null;
create index if not exists idx_decisions_workspace_created on public.decisions (workspace_id, created_at desc) where deleted_at is null;

-- Full-text retrieval over memory text and kind. Semantic retrieval is not
-- configured here; the store falls back to this index.
-- array_to_string() is STABLE, not IMMUTABLE, so it cannot appear in an index
-- expression; tags are indexed natively instead.
create index if not exists idx_memories_text_search on public.memories using gin (to_tsvector('simple', text || ' ' || kind));
create index if not exists idx_memories_tags on public.memories using gin (tags);

alter table public.memories enable row level security;
alter table public.decisions enable row level security;

-- The service-role key used by the server bypasses RLS. No anon policy is
-- created: memory is workspace-scoped and only reachable through the gateway.
