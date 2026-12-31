# RADARMatrix — Feature and Capability Inventory

> Baseline: `main` at `747cc2381d368147821007be6d06ef2c5c393ace`  
> Audit date: 31 December 2026  
> Scope: repository source, manifests, project documentation, GitHub PR metadata and available Actions evidence. No production deployment or live provider action was performed.

## Status vocabulary

- **IMPLEMENTED + VERIFIED:** suitable test or runtime evidence confirms the behavior within the stated scope.
- **IMPLEMENTED, NOT VERIFIED:** implementation exists; adequate current verification is unavailable.
- **PARTIAL:** some layers exist, but the end-to-end workflow or required dependencies are incomplete.
- **PROTOTYPE / EXPERIMENTAL:** exploratory or limited implementation, not a dependable production capability.
- **DOCUMENTED / PLANNED:** product or architecture intent exists without sufficient implementation evidence.
- **DISABLED / GATED:** implementation exists but is deliberately disabled or requires approval/configuration.
- **BROKEN / REGRESSED:** current evidence demonstrates failure.
- **UNKNOWN:** available evidence is insufficient.

A status applies only to the specific capability described, not to the entire subsystem or product.

## Executive summary

| Domain | Current evidence-based status | Key boundary |
|---|---|---|
| Matrix Console | IMPLEMENTED; build/typecheck/smoke gates exist | Production UI and all live API connections not verified here |
| Neural Console | IMPLEMENTED + VERIFIED at component/test level | Canvas 2D renderer; node availability is separate from backend health |
| Matrix API | IMPLEMENTED | Active deployment config and end-to-end production health not checked |
| MCP transport | IMPLEMENTED + locally tested | Target-domain production endpoint not verified |
| OAuth authorization flow | IMPLEMENTED + locally tested | Live client onboarding and production issuer validation not verified |
| Agent skill corpus | IMPLEMENTED + integrity-manifest design | Skills are guidance, not permission grants |
| Agent routing planner | IMPLEMENTED + tested | Strictly plan-only, no MCP tool grants |
| Master Intelligence orchestration | IMPLEMENTED | Separate from specialist profile planner; production composition acceptance needed |
| Master Intelligence execution engine | IMPLEMENTED + test suite | Provider availability, durable production state and live workforce flow need acceptance |
| Task queue / worker runtime | IMPLEMENTED | Production durability and multi-worker guarantees not established by local tests |
| D1 durable transaction runtime | IMPLEMENTED locally; DISABLED / NOT INTEGRATED | Feature flag false; staging acceptance and production integration outstanding |
| Memory stores / local RAG | IMPLEMENTED | Canonical production persistence and cross-service sync unresolved |
| Supabase production persistence | PARTIAL / BLOCKED | Prior project documented as deleted; replacement pending |
| Model catalogue / routing | IMPLEMENTED | Catalogue is not proof of provider credentials, quota or health |
| Integration gateway | IMPLEMENTED foundation | Each provider's authorization and health must be proven independently |
| Composio bridge | IMPLEMENTED foundation | Per-account live authorization and allowed tool scope require verification |
| Matrix IDE | IMPLEMENTED with remote and local modes | Remote execution only when execution host is configured |
| Matrix API workspace | IMPLEMENTED | Registered project roots required; Git operations read-only |
| Execution host | IMPLEMENTED | Requires private host, bearer token, registered roots and operational hardening |
| Code-server cloud desktop | IMPLEMENTED deployment assets | Persistent VM and secure access must be provisioned |
| XFCE GUI desktop | IMPLEMENTED deployment assets | Persistent VM, private access and authenticated gateway still required |
| Halo OS | PARTIAL | Desktop shell/navigation, not a complete operating system |
| RADAR OS | PROTOTYPE / DEVELOPMENT SCAFFOLD | README explicitly says not a bootable release |
| Browser extension | PARTIAL | Source exists; live browser bridge/session behavior needs verification |
| Brand Studio | IMPLEMENTED foundation | Production persistence/provider mutations remain gated |
| Naruto archive / Shorts pipeline | IMPLEMENTED workload | Production media rights, account authorization and publishing require separate checks |
| Local Ollama | IMPLEMENTED integration path | Requires local Docker/Ollama and model availability |
| Webhook security/event pipeline | IMPLEMENTED + CI evidence | Passing tests do not prove every production provider is configured |

## Detailed inventory

### 1. Console and operator experience

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| React/Vite Matrix Console | `apps/matrix-console/`, package scripts | IMPLEMENTED | Main operator UI |
| Authentication gate | `AuthGate.tsx`, API auth modules | IMPLEMENTED | Production deployment policy still requires live validation |
| Neural brain renderer | `components/neural-core/NeuralBrainCore.js`, `brainData.js` | IMPLEMENTED | Canvas 2D renderer migrated from RADARSite |
| Neural node registry | `NeuralNodeRegistry.ts` | IMPLEMENTED | Maps module IDs/routes and availability states |
| Module panels and navigation | `NeuralModulePanel.tsx`, `App.tsx` | IMPLEMENTED | Existing module screens hosted in console shell |
| Voice control | `VoiceControl.tsx`, `voiceCommands.ts` | IMPLEMENTED, NOT VERIFIED | Browser/device voice behavior needs runtime test |
| Operator status and health | `admin-status.cjs`, console modules | PARTIAL | Health sources exist; production host coverage not verified |

### 2. Intelligence and agent system

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| Domain classification | `master-intelligence.cjs` | IMPLEMENTED | Intake classification vocabulary |
| Specialist routing | `agent-routing.cjs`, `registry.json` | IMPLEMENTED + VERIFIED within planner scope | Deterministic and bounded |
| Skill loading and integrity | `skill-import.cjs`, `skill-manifest.json` | IMPLEMENTED | Hash/byte inventory and on-demand loading |
| Vibe Queue source integration | `apps/agent-skills/source/radar-vibe-queue/` | IMPLEMENTED | Vendored source and supporting resources |
| Master Agent context loading | `master-agent.cjs` | IMPLEMENTED | Resolves profile, skills, workflows and cues; does not itself execute |
| Department/workforce model | `agent-workforce.cjs`, `workforce-map.json` | IMPLEMENTED | Test evidence must be checked per branch |
| Master Intelligence task orchestration | `master-intelligence.cjs` | IMPLEMENTED | Produces tracked plans and enqueues tasks |
| Execution engine | `master-intelligence-execution.cjs` | IMPLEMENTED | Separate execution path; not equivalent to plan-only registry |
| Model receipts | `model-receipts.cjs` | IMPLEMENTED | Invocation evidence/hash-chain design |
| Continuous operations | `continuous-ops.cjs`, health/recovery scripts | IMPLEMENTED foundation | Live worker fleet not proven |
| Agent tool grants | `registry.json` and validation in `agent-routing.cjs` | DISABLED / PLAN-ONLY | Profiles require empty MCP grants and plan_only mode |

### 3. Memory and knowledge

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| File-backed memory | `memory-store.cjs` | IMPLEMENTED | Local runtime store |
| Durable memory adapter | `memory-store-durable.cjs` | IMPLEMENTED | Persistence semantics and production location require verification |
| Supabase store adapter | `supabase-store.mjs` | IMPLEMENTED adapter | Prior production project retired; replacement not established |
| Repository knowledge | `repo-knowledge.cjs` | IMPLEMENTED | Project/repository knowledge retrieval |
| Local RAG | `local-rag.cjs` | IMPLEMENTED | Local retrieval path |
| Source fetcher | `source-fetcher.cjs` | IMPLEMENTED | Source ingestion; source trust rules still apply |
| Canonical cross-project source of truth | Architecture and deployment docs | PARTIAL | Persistence and sync ownership require reconciliation |

### 4. Models and integrations

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| Model catalogue | `packages/llm-catalog/catalog.json` | IMPLEMENTED | Describes candidate providers/models |
| Model routing | `model-router.cjs` | IMPLEMENTED | Capability/profile routing |
| Provider adapters | `llm-providers.cjs`, `model-provider.cjs` | IMPLEMENTED | Credentials and live service health are external |
| Secure model gateway | `secure-model-gateway.cjs` | IMPLEMENTED | Production policy/config requires review |
| Integration catalogue | `integration-catalogue.cjs` | IMPLEMENTED | Discovery metadata is not authorization |
| Integration gateway | `integration-gateway.cjs` | IMPLEMENTED | Lifecycle state machine and assignments |
| Integration health | `integration-health.cjs` | IMPLEMENTED | Live provider checks need actual configured accounts |
| GitHub read-only adapter | `github-readonly.ts` | IMPLEMENTED | Mutating repo operations are a separate authority surface |
| Composio bridge | `composio-bridge.mjs`, webhook routes | IMPLEMENTED foundation | Connection and account-level action verification required |
| Windsor action policy | `windsor-action-policy.cjs` | IMPLEMENTED | Analytics access is not automatically Matrix server access |
| Social/messaging providers | Connector architecture document | DOCUMENTED / PLANNED or UNKNOWN per provider | No blanket claim of live WhatsApp/Instagram/Telegram/X/iMessage access |

### 5. MCP and identity

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| MCP tool contracts | `chatgpt-app-contract.ts` | IMPLEMENTED | Tool schema and role model |
| Streamable HTTP transport | `mcp-server.ts` | IMPLEMENTED + locally tested | Loopback test is not production deployment |
| Gateway validation and RBAC | `mcp-gateway.ts` | IMPLEMENTED + tested | Workspace scoping and tool boundaries |
| OAuth authorization-code + PKCE | `auth/oauth-server.ts`, `docs/MCP-OAUTH.md` | IMPLEMENTED + locally tested | Live issuer/client validation not established |
| Production MCP endpoint | Target `matrix.remradar.com/mcp` | UNKNOWN / NOT VERIFIED | Must be checked against actual deployed service |
| Founder auth / TOTP | API auth modules and tests | IMPLEMENTED | Production config and recovery acceptance required |
| API bearer credentials | Auth/token modules and PR #66 | PARTIAL | Verify canonical main implementation and live issuance/revocation path |
| Private single-founder policy | `docs/RADARMATRIX-PRIVATE-FOUNDER-INSTANCE.md` | REQUIRED POLICY | Policy does not itself prove deployment enforcement |

### 6. Workspace and execution

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| Matrix IDE editor | `MatrixIDE.tsx`, CodeMirror modules | IMPLEMENTED | Editor and workspace modes |
| Local virtual workspace | `workspace.ts` | IMPLEMENTED fallback | Browser-local and non-persistent |
| Remote workspace API client | `remoteWorkspace.ts` | IMPLEMENTED | Uses authenticated API routes |
| Confined Matrix API workspace | `workspace.mjs` | IMPLEMENTED | Explicit roots, path confinement, atomic text writes |
| Workspace Git inspection | `workspace.mjs` | IMPLEMENTED | Read-only status/log/diff |
| Workspace terminal | `workspace.mjs` | IMPLEMENTED | Allowlisted read-only commands |
| Remote execution client | `remote-execution.mjs` | IMPLEMENTED | Requires URL and server-held token |
| Execution host | `apps/execution-host/server.mjs` | IMPLEMENTED | Authenticated, confined, allowlisted real commands and audit log |
| IDE-to-execution-host production wiring | Environment-dependent | PARTIAL / NOT VERIFIED | Must verify deployed configuration and end-to-end operation |
| D1 transaction bridge | D1 runtime and Worker | DISABLED / NOT INTEGRATED | Local-only tests; execution flag false |

### 7. Desktop and operating system

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| Halo OS shell | `HaloDesktop.tsx`, `haloApps.ts` | PARTIAL | Console desktop shell, not a full OS |
| Code-server desktop | `infra/cloud-desktop/docker-compose.yml` | IMPLEMENTED deployment assets | Requires provisioned VM |
| XFCE GUI desktop | `docker-compose.gui.yml`, `README-GUI.md` | IMPLEMENTED deployment assets | Requires VM and private authenticated access |
| Cloud server | `infra/cloud-server/` | IMPLEMENTED deployment assets | Host provisioning and production health not verified |
| ARM64 deployment | `infra/oci-arm64/` | PARTIAL | Target infrastructure work; no blanket hardware acceptance |
| RADAR OS | `os/radar-os/` | PROTOTYPE / STAGE 0.1 | Development/validation scaffold, not a bootable release |

### 8. Other product workloads

| Capability | Evidence | Status | Notes |
|---|---|---|---|
| Brand Studio | `apps/brand-studio/` | IMPLEMENTED foundation | Production storage and mutations gated |
| Browser extension | `apps/browser-extension/` | PARTIAL | Browser session/host adapter requires live verification |
| Naruto fight archive | `apps/naruto-fight-archive/` | IMPLEMENTED | Data provenance and rights remain operational requirements |
| Shorts pipeline | `shorts-routes.mjs`, archive tests/workflows | IMPLEMENTED | Publishing remains account/approval dependent |
| Local Ollama | `infra/ollama/`, local agent modules | IMPLEMENTED integration path | Requires local runtime and model |
| RADAR Sonic Engine knowledge | `apps/agent-skills/skills/radar-sonic-engine/` | IMPLEMENTED knowledge package | Does not prove a running standalone audio engine |

## Verification and CI evidence

The latest main-branch full CI run visible in the audit snapshot was 29 December 2026 at commit `747cc2381d368147821007be6d06ef2c5c393ace`, and it succeeded. The same commit also had successful Agent Runtime CI and Local Ollama Integration workflows.

The latest inspected 31 December feature-branch PR #84 workflow evidence included failures in:
- RADAR OS scaffold regression tests.
- The aggregate `npm test` job.
- Agent workforce tests.
- The aggregate CI evidence report.

The same feature-branch run showed successful TypeScript checks, Matrix Console build/typecheck, authority-boundary check, dependency hygiene, webhook security, event pipeline/D1 adapter tests and local Cloudflare compatibility.

These are different branches and different workflow runs. Do not describe PR #84 failures as a failure on main, or main's earlier success as proof that the current feature branch is green.

## Open verification questions

1. Does the deployed `matrix.remradar.com` API match the current main commit?
2. Is the live MCP route reachable and authenticated from an external client?
3. Which production store is canonical for memory, task history, approvals and audit events?
4. Is the Matrix API workspace root configured for the intended repositories?
5. Is a remote execution host provisioned, private, authenticated and reachable?
6. Which model providers have valid credentials, quota and current health?
7. Which Composio accounts have completed their own authorization and scope review?
8. Are the cloud desktop and GUI desktop hosted on a persistent VM with tested backups and authenticated access?
9. What is the current accepted RADAR OS build/boot evidence for each architecture?
10. Which open PRs contain work that should be reconciled before further feature expansion?

Update this inventory whenever one of these questions is answered by fresh evidence.
