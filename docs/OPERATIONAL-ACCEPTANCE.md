# RADARMatrix Operational Acceptance Checklist

Status date: 2027-01-01. This checklist separates local evidence from production acceptance.

## Local gates completed on this branch

- [x] Verified clean starting `main` at `747cc2381d368147821007be6d06ef2c5c393ace`.
- [x] Baseline full test suite: 60 suites, 827 checks passed.
- [x] Baseline root typecheck, authority-boundary check, Matrix Console typecheck/build, and deployment smoke.
- [x] Final full suite: 67 suites, 880 checks passed; root and Console typechecks, authority boundary, deployment smoke, OAuth/MCP, protocol, provider/client, API v1 authorization, and real HTTP legacy-chat authentication checks passed.
- [x] Matrix Console production build passed; its separate smoke test retains the pre-existing missing `NeuralRegionFocus` marker failure.
- [x] Canonical task-envelope file/D1 idempotency tests.
- [x] Local D1 memory, workspace isolation, audit immutability, encrypted backup and restore tests.
- [x] Shared-brain memory, tool-handler, task, chat, and integration-health tests.
- [x] Channel pairing, deduplication, continuity, signature, and honest-state tests.
- [x] API v1 authentication, workspace isolation, request metadata, idempotency, role/scope/tool-grant authorization, pairing authority, and founder-only API-client tests.
- [x] Provider health states, execution-manifest denial, API-client key hashing/rotation/revocation, and credential-safety tests.
- [x] MCP protocol negotiation tests for supported and unsupported revisions.
- [x] Existing denial and authority-hardening suites preserved and passing.

Final counts and any remaining failures are recorded in [VERIFICATION-REPORT.md](VERIFICATION-REPORT.md).

## Production gates not completed

- [ ] Founder approval for deployment and merge.
- [ ] Production D1 migrations and rollback runbook reviewed and approved.
- [ ] D1/R2 resources, backup key, backup schedule, retention, and restore drill approved.
- [ ] Multi-instance OAuth, membership, idempotency, approval, and rate-limit acceptance against shared D1.
- [ ] Dedicated staging Worker acceptance, including restart/recovery and emergency stop.
- [ ] Production MCP discovery, OAuth PKCE, refresh rotation, revocation, origin, and scope verification with a real client.
- [ ] Real authorized channel accounts and complete inbound-to-reply acceptance for each enabled channel.
- [ ] Live provider invocation and model receipts for every claimed provider.
- [ ] Matrix Console production build/deployment and iPhone usability verification.
- [ ] Security penetration test beyond the repository’s negative test matrix.

## Activation rules

`EVENT_GATEWAY_ENABLED` remains false unless the dedicated staging Worker passes acceptance and the founder authorizes activation. No production webhook, cron, migration, deployment, credential, or permission change is implied by this branch.

## Required end-to-end evidence

For every enabled interface, retain evidence for:

```text
verified inbound request
-> sender/principal authentication
-> canonical conversation/task envelope
-> shared brain and permitted memory/context
-> provider and specialist routing
-> permission and approval decision
-> governed execution
-> result verification
-> response to the originating interface
-> memory and audit records
```

A mocked test proves only the mocked path. It does not prove a live integration.
