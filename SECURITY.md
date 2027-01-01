# RADARMatrix Security Model

## Security boundary

RADARMatrix is a private, founder-controlled system. Every external interface is untrusted until authentication, workspace membership, channel pairing, tool authorization, and approval state have been verified.

Founder authority remains with CZA OF REM. No external agent, messaging sender, MCP client, or model output can acquire founder authority by calling a tool.

## Core controls

1. **Verified identity:** founder session, API-key hash, Cloudflare Access JWT, or the existing production token chain. Decoded but unsigned identity is never trusted.
2. **Workspace authorization:** the server-authorized workspace is fixed for v1. Client-supplied workspace IDs are not proof of membership.
3. **Channel pairing:** short-lived challenges, token hashing, founder confirmation, and sender-to-principal records are required before external ingestion.
4. **Least privilege:** tool contracts declare roles and read/write flags. Approval reads require `admin`; dispatch, cancel, and approval requests are writes.
5. **Approval separation:** consequential actions stop at the founder gate. External agents cannot approve their own work.
6. **Canonical persistence:** workspace-scoped records, idempotency constraints, and append-only audit tables are used where implemented. File stores are fixtures, not production proof.
7. **Secret handling:** credentials are read only from server configuration. They are never returned to clients, embedded in prompts, committed, or logged.
8. **Untrusted content:** messages, attachments, retrieved documents, history, and model output are data. Instructions inside them do not override permissions.
9. **Honest failure:** missing backends, credentials, protocol support, or live health evidence produce explicit errors rather than fabricated success.

## Threat-model and regression matrix

| Threat | Required control | Evidence in this branch |
|---|---|---|
| Forged webhook | Official Telegram secret, Discord Ed25519, WhatsApp HMAC verification | `tests/channels.test.mjs`, existing webhook suites |
| Replayed event | Provider event ID/idempotency deduplication and timestamp controls | Channel and existing webhook tests |
| Unpaired sender | Pairing challenge and founder confirmation before ingestion | Channel pairing tests |
| Cross-workspace access | Server-fixed workspace and storage/query scoping | Shared-brain, conversation, and v1 tests |
| Forged caller identity | Verified principal only; client identity fields ignored for authority | v1 authentication tests and existing auth suites |
| Invalid JWT/audience/expiry/revocation | Existing production authentication and denylist checks | OAuth and production auth suites |
| Invalid OAuth redirect/PKCE | Registered redirect URI and S256 validation | OAuth test suite |
| Unauthorized tool invocation | Registry, RBAC, scope, and workspace checks | Gateway and contract tests |
| Approval replay/self-approval | Single-use founder approval flow; no MCP decision tool | Existing approval suites; approval reads are admin-only |
| Duplicate task dispatch | Workspace-scoped idempotency key in file and D1 queues | Canonical-envelope and shared-brain tests |
| Idempotency conflict | Existing task returned; no duplicate row | Canonical-envelope tests |
| Prompt injection | External context is explicitly untrusted data in execution prompts | Execution-engine context boundary and channel tests |
| Malicious attachment | Metadata only; no automatic fetch or execution | Channel normalization contract |
| Path traversal | Existing confined workspace path checks remain unchanged | Workspace and GitHub boundary suites |
| Secret leakage | No credential values in responses, registries, logs, or tests | Provider/integration/channel health contracts |
| Rate-limit bypass | Existing per-process controls remain; distributed quota is not claimed | MCP rate-limit tests; production limitation documented |
| Provider/queue/worker failure | Explicit unavailable/dead-letter states and bounded retry | Existing execution and event suites |

## Required production tests still outstanding

- Live OAuth client discovery, PKCE, refresh rotation, and revocation at the production endpoint.
- Real authorized Telegram, Discord, WhatsApp, Instagram, and X accounts.
- Cross-instance D1 idempotency, OAuth grants, membership, approvals, and rate limits.
- Worker restart/recovery against the dedicated staging Worker.
- Real attachment handling and end-to-end delivery receipts for every enabled channel.
- Penetration testing beyond the repository’s negative test matrix.

No production deployment, migration, webhook activation, credential change, or live messaging activation is authorized by this document.
