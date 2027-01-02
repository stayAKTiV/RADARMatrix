# ADR: Canonical Persistence — D1 Production Target and Local Verification

Status: PROPOSED for production; local implementation and drills verified on 2027-01-01. No production migration, remote D1/R2 operation, backup schedule, or deployment was performed.

## Context

The repository contains file-backed memory and task stores, an in-memory governed store, a Supabase adapter, and several D1 adapters. Their existence does not prove that one production persistence authority is configured. This ADR separates the local implementation from the production decision.

## Decision

Cloudflare D1 is the proposed production authority for relational state: governed memory, canonical task envelopes, webhook events, governance records, operations, and audit events. Cloudflare R2 is the proposed encrypted object-backup target. File-backed stores remain development and test fixtures. Supabase is not a canonical production authority; removing it requires a separate founder decision.

## Implemented and verified locally

- Migration `0008_canonical_task_envelope.sql` adds workspace, actor, context, specialist, model, permission, approval, idempotency, and contract-state fields to agent tasks.
- The file task queue and D1 task adapter deduplicate on `(workspace_id, idempotency_key)` and preserve the canonical envelope.
- Migration `0009_memory_store.sql` defines workspace-scoped memory records, metadata, and append-only audit tables with SQL triggers.
- `d1-memory-store.ts` provides a workspace-bound D1 persistence adapter behind the existing governed-memory policy layer.
- `persistence-backup.cjs` provides AES-256-GCM encrypted snapshots, checksum verification, workspace-checked restore, and dry-run behavior through injected storage sinks.
- `scripts/restore-drill.mjs` and `tests/persistence-consolidation.test.mjs` exercise local SQLite/D1-shim persistence, policy enforcement, audit immutability, workspace isolation, encrypted backup, tamper refusal, and restore verification.

Verified commands:

```bash
RADARMATRIX_RUNTIME_MODE=test node tests/canonical-task-envelope.test.mjs
RADARMATRIX_RUNTIME_MODE=test node tests/persistence-consolidation.test.mjs
```

These tests use local SQLite/D1 shims and temporary files. They do not prove Cloudflare D1, R2, multi-instance behavior, production capacity, or a deployed Worker.

## Production boundaries

- Applying migrations 0008 or 0009 to any Cloudflare database requires explicit founder authorization and a reviewed migration runbook.
- Production composition must select the D1 adapters through a trusted Worker composition root; it must not silently select file or Supabase fixtures.
- R2 backup scheduling, bucket creation, retention deletion, `RADARMATRIX_BACKUP_KEY` provisioning, and remote restore drills require separate founder approval.
- The remote Wrangler CLI export/restore path from PR #88 is intentionally not included in this branch. A production restore should use an approved Worker binding or reviewed Cloudflare export/import process, not an unattended CLI loop.
- Multi-instance OAuth grants, membership, idempotency, approval redemption, and rate limits require transactional shared storage and explicit acceptance tests before scaling.

## Recovery requirements

Before any production migration: take an encrypted backup, verify its checksum and workspace, test restore into an isolated staging database, record row counts and sample-record checks, and define rollback. Retention and RPO/RTO targets are deployment decisions and are not claimed as verified here.

## Founder gates

Production migrations, remote D1/R2 writes, credential provisioning, backup scheduling, retention deletion, deployment, and merging this branch remain founder-controlled actions.
