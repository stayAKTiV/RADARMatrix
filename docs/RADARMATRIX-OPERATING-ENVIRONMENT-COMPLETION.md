# RADARMatrix — Operating Environment Completion Programme

Audit date: 2026-12-20  
Implementation branch: `feat/matrix-operating-environment-completion`  
Parent baseline: `feat/halo-os-shell-auth-brain-viewport` at `4f05250da7ca9a0b4fdd7753b1af53ccda458245`

## Mission

Complete RADARMatrix as the persistent operating environment and executive intelligence layer for Royal Empire Management (REM). The product must work as one governed system across the Matrix Console, Halo OS, cloud workstation, IDE, agent runtime, external MCP/API clients, messaging channels, and REM's existing publishing projects.

This is a completion programme, not a collection of disconnected demos. Every capability must expose truthful lifecycle state: `NOT_IMPLEMENTED`, `SCAFFOLDED`, `CONFIGURED`, `RUNNING`, `VERIFIED`, `DEGRADED`, or `BLOCKED`. A UI panel, registry entry, README, or passing unit test alone does not prove a production integration.

## Audit baseline — 2026-12-20

| Area | Evidence in repository | Actual state / gap |
|---|---|---|
| Cloud desktop | `infra/cloud-desktop/` uses code-server, Docker Compose and named volumes | Persistent browser IDE foundation only. README explicitly says it is **not** a full graphical Linux desktop. No cloud host has been provisioned or health-verified from this repository. |
| Cloud server | `infra/cloud-server/` runs Ollama, Open WebUI and a governed runtime with named volumes | Deployable Compose foundation, but host provisioning, resource sizing, public access boundary, backup destination and production health are not verified. |
| Matrix IDE | `apps/matrix-console/src/ide/`, CodeMirror 6, virtual workspace | Editor UI is real; filesystem and terminal are browser-local/in-memory. No real remote shell, repository filesystem, process execution, Git remote or VS Code extension host. |
| Agent routing | `apps/mcp-server/src/runtime/agent-routing.cjs` and `apps/agent-skills/registry.json` | Deterministic planning only. Registry enforces `plan_only`, zero MCP tool grants and no more than two specialists. This is not a durable executing workforce. |
| Agent ecosystem | `apps/agent-skills/agent-registry.json` and `agent-ecosystem.cjs` | Identity, lifecycle and permission contracts exist. Several named REM agents, including CZA OF REM, remain PROPOSED; registration does not confer execution. |
| LLM catalogue | `packages/llm-catalog/catalog.json`, `llm-providers.cjs`, `model-provider.cjs` | Provider catalogue and credential-aware adapters exist. A catalogue entry is not proof of a working key, quota, uptime or usable model. Free tiers cannot guarantee uninterrupted hosted inference. |
| Matrix API / chat | `apps/matrix-api/server.mjs` | Has a direct model-invocation path with a small verified fallback list. This is separate from plan-only specialist routing and does not yet establish durable multi-agent execution. |
| MCP / external agent API | `apps/mcp-server/src/mcp-gateway.ts`, auth modules and OAuth protected-resource metadata | Protocol and authority foundations exist. Public production endpoint, client registration, scoped key issuance, rotation/revocation and end-to-end external-agent verification remain gated. |
| Social and messaging | Integration catalogue and distribution architecture document | No verified production WhatsApp, Instagram DM, Telegram, X or iMessage channel adapter is established by this audit. Discovery is not authorization. |
| RADARSite publishing | `stayAKTiV/RADARSite`: sitemap routes, Notion-to-CMS publish route, Spotify playlist/feed Workers and release metadata | Reusable publishing primitives exist. A general cross-platform social scheduler/publisher was not verified. RADARSite sitemap and CMS remain the content source of truth. |
| dUMb | `stayAKTiV/dUMb` README and API | Project is being rewritten; Editor API/MCP/headless automation are listed as future work. Local clipping preview is explicitly not production-ready. Do not treat it as a live social distribution engine. |
| Halo OS | Matrix Console route, desktop component and PWA work | Shell and navigation are under development; not yet a complete Linux desktop or standalone operating environment. |

The current parent PR #48 has passing GitHub CI and Local Ollama Integration Tests at its recorded head. Those workflows do not verify the cloud host, full GUI desktop, external messaging, production MCP, provider authorizations or publishing outcomes.

## Architecture invariants

1. **One Matrix brain:** all interfaces use the same identity, task ledger, memory policy, agent registry, model router, audit log and approval service.
2. **One conversation/task envelope:** messages arriving from web chat, WhatsApp, Telegram, Instagram, X or an Apple-supported route resolve to a canonical user, channel, conversation and task ID.
3. **No fake integrations:** discovery, credentials present, provider authorization, network reachability, webhook verification and successful action are separate states.
4. **Prepare is not Execute:** analysis, drafting, code changes in a branch and tests may proceed within delegated scope. Publishing, sending external communications, merging, production deployment, deleting data, spending, and credential/permission changes require the relevant approval.
5. **Least privilege:** channel adapters receive only the actions and scopes they need. Sender identity is verified and linked to a Matrix principal before privileged requests are accepted.
6. **Durable by design:** task state, workspace files, model configuration, conversation history and backups survive restarts. Do not claim 24/7 execution on a sleeping/free web process.
7. **Provider portability:** local models and hosted providers are adapters behind a common interface. Health, latency, context, modality, cost, rate limits, license and data policy are recorded per model.
8. **Existing projects are integrated, not duplicated:** RADARSite, dUMb, RADARMe, Halo OS and other REM repositories remain their own sources of truth. Matrix orchestrates them through documented APIs, webhooks and scoped repository tools.
9. **Mobile-first control:** operator workflows must be usable from the user's iPhone without requiring a local laptop. A full cloud desktop remains available for complex work.
10. **Truthful operational UI:** show actual host health, queue depth, running jobs, model availability, channel authorization, publishing receipts and failure states.

## Programme workstreams and acceptance criteria

### W1 — Persistent Cloud Linux Workstation (P0)

Deliver a real browser-accessible Linux desktop, not just a code editor.

- Provide an Ubuntu/XFCE-class graphical desktop with a browser, file manager, terminal, Git, archive tools, audio/video utilities as needed, and the Matrix IDE.
- Use a multi-architecture image where supported (`linux/amd64` and `linux/arm64`) and document the ARM64/Raspberry Pi compatibility boundary. Raspberry Pi OS compatibility must be tested on ARM64; do not call CPU emulation a native Raspberry Pi environment.
- Persist `/home`, workspace, IDE extensions/settings, browser profile where appropriate, and project checkouts on named or managed volumes.
- Include suspend/resume, session recovery, disk quotas, resource monitoring, snapshots and tested off-host backups.
- Keep the desktop service private behind the Matrix authentication gateway; no unauthenticated VNC/noVNC, SSH, Docker socket or Ollama exposure.
- Provide a separate remote IDE endpoint and desktop GUI endpoint, both linked to the same workspace and identity.
- Add a one-click Halo OS entry point to the cloud desktop and a clear status panel for host/desktop health.
- Provisioning target must be an always-on ARM64 or x86_64 cloud VM with persistent SSD. Render static hosting is not a Linux VM and must not be represented as one.

**Acceptance:** a fresh session can sign in from iPhone, open the GUI, browse and edit a persistent file, use a real shell process, clone a private repository through a secure credential flow, restart the desktop container, and recover the same files/settings. Verify backup restore to a clean volume. Run an ARM64 smoke test on native ARM64 hardware/runner.

### W2 — Real Matrix IDE and VS Code compatibility (P0)

- Replace the browser-local virtual filesystem with a server-backed workspace API and filesystem adapter.
- Implement safe terminal sessions with real process execution inside an isolated per-user/per-project container or VM; no host shell from the browser.
- Implement Git status, diff, branch, fetch, commit and push through scoped credentials and approval policy.
- Integrate a VS Code-compatible editor/extension host. Prefer Open VSX-compatible extensions and report extension compatibility explicitly; do not promise proprietary Microsoft Marketplace extensions where licensing or gallery restrictions prevent them.
- Support extension install/disable/update, settings, keybindings, language servers, debugging and workspace tasks with resource limits.
- Connect Matrix connectors and MCP servers to IDE tool discovery. Agents may inspect files and propose patches; tool execution must use the same authorization and audit system.
- Share workspaces with cloud desktop and Halo OS; preserve tabs and sessions.

**Acceptance:** IDE edits the actual persistent repository; terminal runs a real isolated command; Git diff reflects the edit; an installed compatible extension works; a Matrix agent can prepare a patch; unauthorized tools fail closed.

### W3 — Durable agent runtime and 24/7 orchestration (P0)

- Evolve plan-only routing into an explicit execution graph: planner, specialist assignment, tool grants, job queue, worker leases, checkpointing, retries, cancellation, timeout, dead-letter handling and audit events.
- Keep the plan-only registry as a safe planning mode; add a separate execution registry/manifest requiring explicit capability declarations and approved tool scopes. Do not silently widen current agent grants.
- Implement a durable queue backed by production storage (D1/Queues or PostgreSQL/Redis where appropriate) and an always-on worker runtime. Verify provider support before selecting infrastructure.
- Support cron/scheduled agents, webhook-triggered agents, event subscriptions and long-running jobs with heartbeats and resumability.
- Add job-level cost/usage budgets, concurrency limits, circuit breakers and operator kill switch.
- Expose agent states: registered, available, assigned, executing, awaiting approval, review, completed, blocked and failed.
- Build regression/evaluation suites for routing quality, tool safety, memory access, task recovery and multi-agent handoff.

**Acceptance:** a real request routes to a specialist, invokes a configured model, calls an authorized tool, writes a durable job record, survives worker restart, retries safely, and reports a verifiable result with evidence. A test with no provider credentials must return a clear unavailable state, not fabricated content.

### W4 — Model and inference fabric (P0)

- Reconcile the existing catalogue with a maintained provider/model inventory. Include open-weight models, genuinely free hosted tiers and local Ollama-compatible models where technically supported.
- Record source, model ID, license, context window, modalities, tool-calling support, region, data retention/training policy, rate limits, credential requirement, current health, last successful probe and fallback suitability.
- Add periodic health checks and live model selection by task class, quality, latency, modality, quota and cost.
- Support local Ollama as a private fallback when the cloud VM has sufficient CPU/RAM; optionally support GPU workers as a separate costed capacity tier.
- Implement per-provider cooldowns, backoff, circuit breakers and transparent fallback traces.
- Never promise unlimited free inference or uninterrupted free hosted APIs. The always-on guarantee belongs to the orchestration service; inference availability is a measured provider capability.

**Acceptance:** model health page shows live probe outcomes; a failed provider is skipped; a working fallback completes a test; usage and quota are recorded; license/data policy is visible before a model is enabled.

### W5 — CZA OF REM / virtual executive twin (P0)

- Promote CZA OF REM from a proposed registry identity into a tested executive agent with a stable role, voice, mission, memory policy and evaluation set.
- Build a versioned REM knowledge base: brand manifesto, company structure, founder-approved strategy, services, project map, brand identity, operating procedures, artist-management principles, current decisions, decision history, risk posture and delegated authority.
- Distinguish sourced institutional facts, founder decisions, hypotheses and agent recommendations. Attach provenance and timestamps to durable records.
- Implement a decision journal: context, options, recommendation, confidence, assumptions, approval status, outcome and retrospective.
- Give CZA cross-project read access within policy, strategic challenge capability, and delegated prepare authority. Execute actions only within explicitly granted authority.
- Preserve the established operating rule: CZA may act independently within delegated authority, interrupting only for consequential decisions or genuine uncertainty. The founder's absence is not consent and must never trigger a takeover.
- Add memory correction, source refresh, stale-fact warnings and scoped retrieval.

**Acceptance:** CZA answers brand/project questions from cited institutional sources, identifies unknowns, challenges contradictions, proposes cross-project priorities and refuses actions outside its authority.

### W6 — Unified messaging access (P1)

Build channel adapters that deliver messages to the same Matrix brain and conversation service.

- **WhatsApp:** official WhatsApp Business Platform Cloud API, inbound webhooks, outbound replies, template handling, opt-in/24-hour service-window policy, delivery receipts and per-number identity binding.
- **Telegram:** official Bot API with webhook secret verification, bot commands, private-chat pairing and optional group mention mode.
- **Instagram:** official Instagram Messaging API for an eligible Professional account, required permissions/App Review, webhook subscriptions and DM reply policy. This is messaging integration, not permission to publish ordinary feed posts or Stories.
- **X/Twitter:** official X API adapter, with endpoint availability, OAuth scopes, pay-per-use credits and rate limits visible. Do not scrape or automate browser sessions as a substitute.
- **iMessage:** no general public iMessage bot API exists. Investigate Apple Messages for Business where eligible, or an explicitly disclosed user-controlled Apple-device bridge/Shortcut. A bridge must not pretend to be a supported cloud iMessage API and must not compromise account/device security.
- Shared inbox with channel badge, thread continuity, attachments, voice-note transcription where authorized, typing/reply state, delivery receipts, handoff to human and channel-specific capability matrix.
- Link a channel sender to a Matrix operator only after explicit pairing/verification. Unknown senders receive public-safe responses and cannot access founder memory, files or tools.
- Sensitive actions from chat require a confirmation challenge bound to the exact action, channel, user, payload and expiry.

**Acceptance:** send a message through each enabled channel, receive it through the canonical gateway, retrieve the same permitted context, and reply through that channel. Verify forged webhook, replay, unpaired sender and expired approval tests.

### W7 — Social publishing and distribution command centre (P1)

The target is to exceed Jetpack Social in operational control, not simply match its cross-post button.

- Use RADARSite's canonical sitemap, release sitemap, CMS content and social-card assets as the content source of truth.
- Discover and integrate existing RADARSite publish routes and Cloudflare Workers (Notion-to-CMS, Spotify playlist sync, release feed/cutout Workers) through scoped APIs and webhooks. Reuse the existing CMS/media pipeline; do not duplicate the editorial database.
- Build a platform capability registry and adapters for supported networks: account connection, post formats, media constraints, scheduling, status, analytics, comments/inbox, retries and deletion/withdrawal where supported.
- Provide editorial calendar, campaign planner, post composer, platform-specific previews, asset transforms, queue, scheduling, approval flow, publishing receipts, retry and incident handling.
- Generate platform variants from a canonical RADARSite article/release without changing the source article. Preserve canonical URLs, attribution and tracking metadata.
- **Instagram constraint:** Stories-only publishing for RADARCharts unless the owner explicitly changes this requirement. Do not enable feed/Reels publishing by default. Keep Instagram DM support separate from publishing permissions.
- Add analytics with source attribution and campaign rollups. Never fabricate reach or engagement when a provider endpoint is unavailable.
- Add a connector comparison/coverage report so Matrix can expose capabilities Jetpack Social does not offer, without claiming unsupported platform APIs.

**Acceptance:** select a RADARSite sitemap/CMS item, generate platform-specific drafts, preview each, approve, publish to a connected test account, capture provider IDs/URLs and receipts, reconcile failures, and verify no duplicate posts after retries.

### W8 — External RADARMatrix Agent API and MCP (P1)

- Publish a stable, versioned MCP endpoint and documented REST API for trusted external agents/IDEs.
- Support scoped client identities and keys with hashed-at-rest secrets, one-time display, expiry, rotation, revocation, last-used metadata and audit trail.
- Scope keys to projects, tools, data classes and action classes; default read-only/prepare. Separate execution grants and require human approval for consequential actions.
- Implement OAuth 2.1 authorization and protected-resource metadata where supported by the MCP host; validate origin, audience, redirect URIs, PKCE, token expiry and revocation.
- Add per-client rate limits, quotas, request IDs, idempotency keys, abuse controls and a status/usage dashboard.
- Keep provider secrets in server-side secret storage, never in prompts, browser bundles, repository files or chat transcripts.

**Acceptance:** register an external test client, complete auth, list allowed tools, read an allowed project, receive a denial for an ungranted tool, execute an approved test action, rotate/revoke the key and verify the old credential no longer works.

### W9 — REM project integrations and operations (P1)

- Create a project registry for RADARSite, dUMb, RADARMe, Halo OS, RADARKit and future repositories, recording canonical repository, deployment target, environment, owner, health endpoint, APIs, webhooks, publishing capabilities and operational status.
- RADARSite adapter: sitemap/CMS reads, article metadata, social-card retrieval, release metadata and existing Spotify/Notion publishing contracts.
- dUMb adapter: treat the current rewrite as a project under development. Integrate only verified APIs; clipping/mastering/render pipelines must expose job state and artifact receipts before Matrix schedules distribution.
- Add GitHub repository sync, branch/PR/CI visibility and scoped branch-level code changes.
- Add a project operations dashboard with deployment health, latest commit, failing checks, queue, incident and owner approval state.
- Add contract tests for each project adapter and graceful degradation when a project is offline.

**Acceptance:** Matrix can discover each registered project, report its verified build/deployment state, trigger only authorized prepare workflows, and consume actual publishing/render receipts.

## Delivery order

1. **P0 foundation:** close PR #48 safely; make TOTP/API server deployable; provision the persistent cloud VM; turn the desktop into a real GUI Linux workspace; connect the IDE to its real filesystem and terminal.
2. **P0 intelligence:** durable queue/worker execution; model health and fallback; promote CZA with institutional memory and authority tests.
3. **P1 access:** MCP/API client registration and key lifecycle; Telegram and WhatsApp first; Instagram DM and X after Meta/X authorization; Apple channel only after a supported route is proven.
4. **P1 distribution:** RADARSite adapter and publishing capability inventory first; then platform-specific scheduler/publishers; dUMb render integration only when its pipeline is actually operational.
5. **P2 hardening:** multi-tenant isolation if required, disaster recovery drills, security review, load tests, accessibility, mobile/TV acceptance and cost controls.

## Required operational dashboard

Every module must expose: implementation state, authorization state, connection state, last health check, last successful operation, error, owner, required environment variables (names only), cost/usage, and next action. The console must never infer `CONNECTED` from a registry record or a saved credential alone.

## Release gates

- No public desktop, terminal, Ollama, database or MCP endpoint without authentication and network restrictions.
- No production deploy until secrets are provisioned directly in the hosting provider, auth enrollment is completed, health checks pass, and rollback is prepared.
- No social publish/send action until the channel account is explicitly connected and the exact content/action is approved.
- No credential value is ever requested in chat or committed to Git.
- No automatic migration or deletion of existing RADARSite/dUMb data.
- No production claim until end-to-end evidence is attached to the relevant workstream.

## External platform constraints to verify at implementation time

- WhatsApp uses the official Business Platform Cloud API, business assets, webhooks and scoped permissions; business messaging pricing and template rules apply.
- Telegram provides a first-party Bot API and webhook delivery with a configurable secret token.
- Instagram messaging requires an eligible Professional account and the applicable Meta app permissions/review; it does not grant general publishing capability.
- X API is consumption/credit billed under its current developer platform terms; cost must be surfaced before use.
- Apple iMessage must not be represented as a general public bot API. Messages for Business or a user-controlled device bridge are separate product paths with separate limitations.

## Source repositories

- RADARMatrix: `stayAKTiV/RADARMatrix`
- RADARSite: `stayAKTiV/RADARSite`
- dUMb: `stayAKTiV/dUMb`

This document is an audited implementation contract. It does not claim that any host, provider account, OAuth scope, messaging number, social profile, API key or production deployment has been provisioned.
