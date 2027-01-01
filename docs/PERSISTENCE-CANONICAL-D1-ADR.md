# ADR: Canonical Production Persistence — Cloudflare D1 + R2 Backups

Status: Accepted (Phase 3, 2027-01-01). Founder-approved direction from the
Phase 1 forensic audit. Supersedes the mixed file/Supabase persistence model.

## Context

Phase 1 found five parallel persistence mechanisms with no single source of
truth: file JSON memory (`memory-store-durable.cjs`), in-memory governed
memory (`memory-store.cjs`), a Supabase workspace store
(`supabase-store.mjs`, project existence unverified), a JSON workspace store
(`workspace-store.mjs`), and seven D1 adapters behind the webhook/event
gateway. There was no backup or restore path at all.

## Decision

**Cloudflare D1 is the canonical production persistence** for all relational
state: governed memory (migration `0009_memory_store.sql`), agent tasks
(incl. the canonical envelope, migration `0008`), webhook events, governance
decisions, operations/tutoring state, and audit trails. Reasons:

- D1 adapters already exist and are tested (`d1-task-queue.ts`,
  `d1-event-store.ts`, governance/operations/scheduler/tutoring adapters);
  the event gateway is deployed against D1 (`EVENT_DB`).
- One storage engine means one backup/restore story (below), one migration
  discipline (`apps/mcp-server/migrations/`), and storage-layer workspace
  isolation via `workspace_id` on every table.
- No new vendor, no new credentials surface: D1 bindings are scoped to the
  Worker; keys never enter the application.

**Encrypted backups live in R2.** `persistence-backup.cjs` exports the managed
tables, encrypts with AES-256-GCM (`RADARMATRIX_BACKUP_KEY`, server-side
secret only), and writes through a sink interface that an R2 binding satisfies
directly (`put(key, body)` / `get(key)`). The manifest carries only counts,
timestamps and a SHA-256 checksum — never secrets or row contents. Restore
verifies checksum + workspace before deleting anything and fails closed on
tamper. The local restore drill (`scripts/restore-drill.mjs`) proves the path
end to end; production scheduling of backups is a deployment decision (see
Founder gates).

**File backends are dev/test fixtures.** `memory-store-durable.cjs` and the
file task queue remain for local development and tests; they are not the
production source of truth. Production composition must not select them.

**Supabase is retired.** `supabase-store.mjs` stays behind the same adapter
seam for reference but is no longer canonical and must report unavailable
honestly when unconfigured (`SUPABASE_SERVER_CREDENTIALS_REQUIRED`). No code
path may assume a Supabase project exists. Removal requires a separate
founder decision.

## Durability rules (unchanged, now storage-enforced)

- Audit records are append-only at every layer: `save()` refuses a snapshot
  that drops/alters one (`AUDIT_APPEND_ONLY`), and `memory_audit_append`
  SQL triggers refuse UPDATE/DELETE.
- Idempotent scheduling: partial unique index on
  `(workspace_id, idempotency_key)` (migration 0008).
- Workspace isolation is a storage property (`workspace_id` on every row),
  not merely an application filter.
- Corruption and newer schema versions fail closed everywhere.

## Retention & recovery

- Backup cadence: before every production migration, plus daily scheduled
  export (deployment-time decision; engine + drill are ready).
- Retention: keep the last 30 daily backups and the last 5 pre-migration
  backups; delete older artifacts from R2 (lifecycle rule or job — founder
  deployment decision).
- Recovery: restore latest verified backup into a fresh D1 (or staging),
  run the drill's verification checks (row counts, checksum, sample records),
  then repoint. Target RPO ≤ 24h at current scale; RTO is a manual drill
  until automated restore is wired.

## Capacity honesty

The schema is indexed for workspace-scoped queries and designed for growth
toward 1,000 users, but **no capacity figure is claimed** without a load
test against real D1. Founder-only access remains in force; capacity work
is future-phase, evidence-gated.

## Founder gates (not done by this ADR)

Applying migration 0009 to any Cloudflare D1, creating the R2 bucket,
setting `RADARMATRIX_BACKUP_KEY`, scheduling production backups, deleting
the Supabase store or project, and merging this branch to `main` all require
explicit founder authorization per HANDOFF.md law.
