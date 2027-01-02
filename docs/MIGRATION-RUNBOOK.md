# D1 Migration Runbook — Founder Approval Required

This runbook is documentation only. Do not execute it against production without explicit founder authorization, a reviewed backup, and a staging restore drill.

## Preconditions

- Record the exact target database, environment, current commit, and approved migration list.
- Confirm migrations 0008 and 0009 are the intended next migrations; inspect all earlier migrations and existing table shapes.
- Take an encrypted backup and verify checksum/workspace.
- Restore that backup into an isolated staging database and run the persistence drill.
- Confirm no remote Wrangler export/restore loop is part of the approved process.

## Staging verification

```bash
npm ci
npm run typecheck
RADARMATRIX_RUNTIME_MODE=test node tests/canonical-task-envelope.test.mjs
RADARMATRIX_RUNTIME_MODE=test node tests/persistence-consolidation.test.mjs
```

These local tests use SQLite/D1 shims. They do not replace staging D1 acceptance.

## Production sequence after approval

1. Stop or drain affected writers according to the approved maintenance window.
2. Apply migrations in numeric order through the approved Cloudflare change process.
3. Verify table columns, indexes, triggers, and workspace-scoped rows.
4. Run D1-backed idempotency, memory, audit, OAuth, membership, and approval checks.
5. Verify rollback and restore evidence.
6. Re-enable writers only after founder sign-off.

## Rollback

Restore the verified pre-migration backup into an isolated target, confirm checksum and workspace, then execute the approved rollback plan. Do not delete production data or R2 objects as part of an unreviewed rollback.

## Evidence to retain

- Approved migration list and exact SQL.
- Backup manifest, checksum, and encryption-key reference (never the key value).
- Staging row counts and sample-record results.
- Production verification output and founder approval timestamp.
