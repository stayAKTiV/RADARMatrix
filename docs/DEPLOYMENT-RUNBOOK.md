# RADARMatrix Deployment Runbook

## Current state

No production deployment was performed for this branch. `matrix.remradar.com` remains unverified by this work.

## Required gates

1. Founder approves the exact branch, commit, target environment, and rollback plan.
2. CI passes on the final commit: typecheck, authority boundary, full tests, Matrix Console typecheck/build, and deployment smoke.
3. Production D1 migrations and R2 backup/restore are separately approved and evidenced.
4. Dedicated staging Worker acceptance passes, including recovery and emergency stop.
5. Production OAuth/MCP discovery, PKCE, scopes, refresh, revocation, and origin checks pass with a real client.
6. Each enabled channel has real authorized-account end-to-end evidence.
7. Provider credentials remain in the platform secret store; no secret appears in logs or client bundles.
8. `EVENT_GATEWAY_ENABLED` remains false until its dedicated staging acceptance and founder activation approval.

## Deployment and rollback

Use the platform’s approved deployment process for the exact commit. Do not deploy over the existing durable-execution Worker. Keep the previous known-good artifact and configuration for rollback. Do not apply migrations or activate webhooks/cron as an implicit part of deployment.

## Post-deployment verification

- Authenticated Console and v1 health/status.
- MCP discovery and a real authorized tool call.
- Provider invocation receipt and model identity.
- Conversation/task/memory/audit records for one authorized test flow.
- Channel delivery receipt for each enabled channel.
- Worker health, queue depth, approvals, and error alerts.

Record actual results in `docs/VERIFICATION-REPORT.md`; do not mark a gate complete from a catalogue entry or a mocked test.
