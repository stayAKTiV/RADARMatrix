# RADARMatrix Feature and Capability Inventory

Audit date: 2027-01-01. Baseline: `747cc2381d368147821007be6d06ef2c5c393ace`.

Scope: repository structure, named architecture/handoff/security documents, Matrix API, MCP server, agent/skill registries, provider and execution runtimes, Cloudflare configurations/migrations, tests, workflows, and open PR metadata. This is not a line-by-line audit of every historical file or a production security audit.

## Status vocabulary

- **IMPLEMENTED + VERIFIED:** code and suitable local tests exist for the stated scope.
- **IMPLEMENTED, NOT VERIFIED:** code exists but live/runtime acceptance is unavailable.
- **PARTIAL:** some layers exist; end-to-end flow or dependencies are incomplete.
- **SCAFFOLDED:** structure or contracts exist without a dependable implementation.
- **NOT IMPLEMENTED:** no implementation evidence found.
- **CONFIGURED:** configuration exists; this does not prove authentication or reachability.
- **RUNNING:** observed running state; not inferred from source alone.
- **VERIFIED:** evidence supports the specific claim only.
- **BLOCKED:** a named external or security prerequisite prevents progress.

## Executive inventory

| Capability | Status | Evidence and boundary |
|---|---|---|
| Matrix Console | IMPLEMENTED; typecheck/build VERIFIED locally | Production UI not verified; separate smoke test has a pre-existing missing `NeuralRegionFocus` marker failure |
| Neural brain interface | IMPLEMENTED; typecheck/build VERIFIED locally | Existing renderer/navigation; visual state is not backend health and the smoke marker failure is pre-existing |
| Matrix API | IMPLEMENTED + VERIFIED locally | Node HTTP composition and route tests; active deployment not checked |
| Founder authentication | IMPLEMENTED + VERIFIED locally | Session, API-key hash, Cloudflare Access and production token tests |
| MCP Streamable HTTP | IMPLEMENTED + VERIFIED locally | Official SDK transport and loopback tests |
| OAuth authorization code + PKCE | IMPLEMENTED + VERIFIED locally | Loopback OAuth tests; live issuer/client validation outstanding |
| MCP protocol 2026-07-28 | BLOCKED | Installed SDK 1.32.3 supports 2025-11-25 and older listed revisions; explicit unsupported-version failure added |
| Shared Master Intelligence facade | IMPLEMENTED + VERIFIED locally | `master-intelligence.cjs` + `brain-service.cjs`; reuses existing engines |
| Master Intelligence execution | IMPLEMENTED + VERIFIED locally | Existing durable queue/worker/model receipt tests; production composition not certified |
| Agent registry and plan-only router | IMPLEMENTED + VERIFIED locally | Canonical registries and routing tests; no implicit tool grants |
| Agent workforce | PARTIAL | Profiles/departments exist; operational execution requires separate manifests and acceptance |
| Provider catalogue/router | IMPLEMENTED + VERIFIED locally | Capability routing, provider health registry, and credential-safety tests; catalogue is not live health |
| Provider credentials/quota | CONFIGURED or UNKNOWN per provider | No credential values inspected or exposed; live invocation required |
| Execution manifest | IMPLEMENTED + VERIFIED locally | Explicit capability/tool grants; plan-only agents remain denied execution |
| API-client registry | IMPLEMENTED + VERIFIED locally | Hashed keys, one-time raw key disclosure, workspace/scope/tool grants, rotation, revocation, and audit tests |
| Governed memory | IMPLEMENTED + VERIFIED locally | Policy-enforced stores and workspace-scoped tests |
| D1 task/memory persistence | IMPLEMENTED + VERIFIED with local SQLite shims | Migrations/adapters/tests; Cloudflare D1 not exercised |
| File persistence | IMPLEMENTED + VERIFIED locally | Development/test fixture only |
| Supabase production persistence | BLOCKED / NOT CANONICAL | Adapter exists; no verified production project or canonical use |
| R2 encrypted backups | IMPLEMENTED locally, NOT LIVE-VERIFIED | Encryption/restore drill; no R2 bucket or remote write performed |
| Canonical conversations | IMPLEMENTED + VERIFIED locally | Pairing, envelopes, dedup, continuity, receipts |
| Telegram adapter | IMPLEMENTED, NOT LIVE-VERIFIED | Official verification/Bot API path; credentials required |
| Discord adapter | IMPLEMENTED, NOT LIVE-VERIFIED | Official Ed25519/bot path; credentials required |
| WhatsApp adapter | IMPLEMENTED, NOT LIVE-VERIFIED | Official Cloud API path; credentials and number binding required |
| Instagram DMs | BLOCKED | Meta eligibility/app approval absent; Stories-only restriction preserved |
| X adapter | IMPLEMENTED, NOT LIVE-VERIFIED | Official OAuth/DM path; no scraping |
| Apple/iMessage | BLOCKED | No legitimate cloud API assumed |
| Integration gateway | IMPLEMENTED foundation | Lifecycle/health tests; each account requires independent verification |
| Matrix IDE/workspace | IMPLEMENTED + VERIFIED locally | Confined workspace and read-only Git/terminal tests |
| Remote execution host | IMPLEMENTED, NOT LIVE-VERIFIED | Requires private host, token and registered roots |
| Halo OS / RADAR OS | PARTIAL / SCAFFOLDED | Shell and OS development artifacts; not a production OS claim |
| Event gateway | DISABLED / GATED | Existing implementation and tests; activation remains founder-controlled |
| Production deployment | NOT VERIFIED | No deployment performed by this branch |

## Technical debt and regression risks

1. Root documentation previously described an older foundation and conflicted with current runtime code; current docs now identify the evidence boundary.
2. File-backed stores remain single-writer/single-instance; distributed correctness requires D1 acceptance.
3. MCP and OAuth rate limits are per-process; distributed quota support is not claimed.
4. The installed MCP SDK does not support the requested 2026-07-28 revision; an SDK upgrade and protocol acceptance suite are required.
5. Several historical HANDOFF sections describe old branches and commits; they are historical, not current status.
6. Open PRs overlap current `main`; blind merging could duplicate or revert implementations.
7. Channel adapters without credentials intentionally report unavailable/blocked states; no live messaging claim is made.
8. Generated Matrix Console `dist` changes from local builds were restored and are not part of this branch.

## Security findings

- Placeholder MCP success records were removed; real registry/memory/task data or explicit errors are returned.
- New v1 routes require verified founder identity and fixed workspace authorization.
- External sender pairing is mandatory before channel ingestion.
- Approval reads are admin-only and no external approval-decision tool was added.
- Remote Wrangler restore/export code from PR #88 was excluded to avoid unattended remote mutation.
- No secrets, production credentials, or live account identifiers were added.

## Unknowns and blockers

- Active production configuration and deployed commit are unknown from repository inspection.
- Live Cloudflare D1/R2/Worker state is unknown.
- Live provider, OAuth client, and messaging account health is unknown.
- Multi-instance and production-scale behavior is unverified.
- Production migration and deployment require separate founder authorization.
