# RADARMatrix Master Build Map

**Document type:** Product and engineering master backlog  
**Owner:** Royal Empire Management / RADARCharts by REM  
**Repository:** `stayAKTiV/RADARMatrix`  
**Status:** AUTHORITATIVE BUILD TARGET — not a declaration that every capability is implemented  
**Last reviewed:** 2026-12-20

## 1. Product mandate

RADARMatrix is the private intelligence, engineering, memory and operating environment for Royal Empire Management and the RADARCharts ecosystem. It must coordinate people, projects, agents, knowledge, software, media, audience, services and business operations through one governed system.

It is not merely a chatbot, social-media bot, MCP server, or dashboard. It is the control plane that understands the organisation, knows the state of its projects, routes work to the right specialist, prepares useful outputs, executes only permitted actions, verifies results and preserves the evidence.

**Operating sequence:** OUTCOME → CONTEXT → CAPABILITY → ROUTING → EXECUTION → VERIFICATION → CONTINUITY.

**Product principles**
- Founder-led authority; specialist agents advise and perform bounded work, but cannot approve their own consequential actions.
- Evidence before assertion. Distinguish VERIFIED, OBSERVED, INFERRED, PROPOSED and UNKNOWN.
- Prepare and execute are different permissions and different lifecycle states.
- Provider discovery, adapter implementation, authentication, authorization, connection health and operational readiness are separate facts.
- Read-only first; least privilege; explicit scopes; revocation and emergency stop.
- Cloudflare-first, portable architecture; avoid unnecessary recurring cost and provider lock-in.
- Reuse existing repositories, skills, agents and modules. Reconcile duplicates rather than creating parallel systems.
- No false claims of connected accounts, working agents, deployed services, completed tests or successful external actions.

## 2. Existing repository baseline (observed, not inferred)

The feature branch reviewed for this map contains 426 tracked tree entries. It already has substantial foundations: MCP gateway and contracts; auth/RBAC and workspace boundaries; agent and skill registries; task queues, scheduler, worker and bounded agent loop; model routing/provider catalogue; memory and project binding; integration gateway/catalogue; governance/approval modules; webhook/event-gateway modules; D1 migrations; Cloudflare Worker configurations; browser extension scaffold; Matrix Console and IDE; Brand Studio; RADAR Sonic skill; GitHub read-only adapter; and a broad test suite.

The following gaps are material:

| Area | Observed repository state | What is still required |
|---|---|---|
| Agent workforce | 14 agents in registry; 2 partially verified, 1 configured, 11 proposed | Validate, test, staff and operationally monitor each department; do not treat proposed agents as active |
| Departments | 18 departments catalogued in the skill registry | Assign and verify accountable leads; complete artist management, immersive engineering, cloud, hardware/OS, legal/rights, data and research coverage |
| Projects | The current skill registry has only RADAR Sonic Engine registered | Canonical inventory and live project binding for all REM/RADAR projects and repositories |
| Integrations | 14 catalogue records; 7 adapters marked implemented, 7 not implemented | Complete priority adapters, verify authorization and live health separately; all current connection states must be checked, not assumed |
| Provider health | LLM catalogue authorization is marked verified, but connection state remains UNKNOWN | Run actual health checks and model canaries; record model/provider availability and cost |
| Instagram | @remradar read-only OAuth helper and tests are scaffolded | Secure route wiring, session-bound CSRF/state, durable state store, encrypted token vault, audit/revoke, tests and owner-led consent canary |
| Matrix Console | UI source explicitly labels local prototype/demo data; Cloud Computer and Halo are future surfaces | Replace demo state with authenticated APIs and live system data; implement planned surfaces as separate projects |
| Runtime | Significant local runtime exists; production flags/configs are deliberately disabled or placeholders | Complete remote Cloudflare resources, secrets, auth, D1/R2 bindings, health checks, staging acceptance and safe deployment |
| Docs | Some older docs still describe retired Supabase/Vercel assumptions or earlier product versions | Reconcile docs and deployment runbooks with the current Cloudflare-first direction and verified state |

This baseline is a repository inspection, not a complete execution audit. The presence of a module, registry entry, workflow or test file does not prove that it passes, is deployed, is authorized or works against a live provider.

## 3. Complete product build map

The following workstreams define the full target. Each must have an owner, source of truth, data model, API contracts, permissions, tests, observability, recovery plan and acceptance evidence before it is called complete.

### A. Executive intelligence and founder command
- CZA OF REM / executive interface and founder command channel.
- REM All Father organisational oversight across Royal Empire Management, RADARCharts, REMXCAPE, Motherland and related ventures.
- Request intake, outcome clarification, domain classification, task decomposition, dependency analysis, priority and routing.
- Executive briefings, decision register, risk register, strategic objectives, OKRs and weekly operating review.
- Founder-only controls: approvals, budgets, permission grants, emergency stop, escalation and override.
- Decision provenance, assumptions, confidence, dissent and follow-through tracking.

### B. Canonical organisational knowledge graph
- Registry of legal entities, brands, projects, repositories, domains, deployments, accounts, products, services, artists, releases, playlists, episodes, campaigns, assets, agents, skills, connectors, tasks, decisions and incidents.
- Typed relationships, ownership, status, source provenance, timestamps, confidence and access classification.
- Project/repository discovery and reconciliation across GitHub; no automatic assumption that a repository belongs to REM without evidence.
- Knowledge ingestion from approved documents, GitHub, websites, connected services and founder decisions.
- Full-text and semantic retrieval, citations, versioning, deduplication, freshness checks and stale-knowledge warnings.
- Durable memory with retention, export, correction and deletion workflows.

### C. Agent workforce and orchestration
- Canonical department map and agent registry; reconcile RADAR Orchestrator, Master Intelligence, CZA, REM All Father, ICARUS, IRUS, RADARForge, RADAR Sonic, community, growth and research roles.
- Complete each agent's mission, system instructions, input/output schema, skills, tools, models, sources, dependencies, memory policy, authority, escalation and evaluation.
- Specialist teams for executive, artist/A&R, marketing, social/community, editorial/cultural research, website, ads/monetisation, Spotify/curation, podcast/audio, email, engineering/DevOps, security, data, finance and rights.
- Agent lifecycle: proposed → configured → validated → available → assigned → executing → review → completed, with blocked/failed/disabled states.
- Multi-agent delegation, independent review, conflict handling, human handoff and bounded concurrency.
- Agent scorecards: task quality, factuality, completion, latency, cost, safety and correction rate.
- No unbounded loops, self-approval, privilege inheritance or undeclared tool execution.

### D. Model and intelligence provider fabric
- Capability-aware model router for reasoning, coding, research, audio, vision, image, video and low-cost background work.
- Provider adapters for supported OpenAI-compatible and native APIs; catalogue free/open-weight/local options without promising perpetual free access.
- Capability, context-window, tool-call, latency, reliability, region, privacy, license and price metadata.
- Credential references only; encrypted secret management, rotation, provider isolation and never expose secrets to the browser or logs.
- Health checks, model canaries, fallback chains, rate-limit handling, quotas, token/cost budgets and usage receipts.
- Local/on-device model support where feasible; explicit offline and degraded modes.

### E. Integrations and connector control plane
- Unified lifecycle: DISCOVERED → REVIEWED → ADAPTER_IMPLEMENTED → AUTHENTICATION_REQUIRED → AUTHENTICATED → AUTHORIZATION_REQUIRED → AUTHORIZED → CONNECTION_TESTED → AVAILABLE, with DEGRADED/UNAVAILABLE/REVOKED/DISABLED states.
- Integration catalogue with supported actions, scopes, data classes, owner, rate limits, webhook support, test coverage and last verified time.
- OAuth/OIDC start/callback, state/nonce/PKCE where applicable, token vault, refresh, revoke and reconnect.
- Per-workspace and per-agent grants; permission diff, consent history and least-privilege review.
- Webhook signature verification, replay protection, idempotency, event inbox, retry, dead-letter queue and audit.
- Connector simulator/contract tests and provider-specific health checks.
- Prioritise GitHub, Cloudflare, Instagram, website/CMS, email, Spotify, podcast distribution, analytics and approved advertising providers.

### F. GitHub and software engineering operations
- Read-only repository intelligence across all approved REM projects: repositories, branches, commits, PRs, issues, Actions, releases, dependencies and deployment evidence.
- Project-to-repository binding and multi-repository dependency graph.
- Agent-assisted audit, architecture review, code search, bug triage, test planning, changelog and release notes.
- Isolated worktrees/branches, patch generation, test execution, CI evidence and review-ready PR preparation.
- CI/CD observability and deployment verification; staging first, production separately approved.
- Secrets and supply-chain scanning, dependency/license checks, SBOM, provenance and artifact integrity.
- Never merge, release, deploy, change secrets or delete without the correct approval.

### G. RADARCharts website and digital service operations
- RADARSite inventory: pages, routes, content types, assets, embeds, SEO metadata, structured data, accessibility, performance and broken links.
- Website command centre for content requests, editorial workflow, CMS/admin, page/CTA/button/link inventory and conversion paths.
- Service catalogue and fulfilment: artist development, representation, documentation, lyrics/sync, playlisting, story building, ads/fan growth, portfolio development and store administration.
- Service request intake, eligibility, quote approval, status, owner, deliverables, SLA, evidence and close-out.
- Forms, submissions, artist inquiries, abuse reports and support triage.
- Search visibility, indexation, analytics, Core Web Vitals, consent and privacy review.
- Content drafting and preview; human approval before publishing, changing prices, navigation, CTAs or production configuration.
- Keep RADARSite production independent from RADARMatrix deployments.

### H. Social media and community operations
- @remradar as the first Instagram pilot; expand only after pilot acceptance to other authorised REM accounts and channels.
- Read-only profile/account identity and permitted public/business metadata first.
- Inbox triage only when official API scopes and consent permit; categorise artist inquiries, fan questions, press, collabs, spam and urgent issues.
- Content calendar, post concepts, captions, creative briefs, asset variants, campaign tracking and approvals.
- Community response drafts, escalation rules, moderation queues and relationship history.
- Collaboration request triage, artist discovery and handoff to artist relations.
- Publishing, comments, DMs, follows, moderation actions and webhook subscriptions require explicit scopes and action-level authorization.
- No scraping, password automation, private APIs, fake engagement or mass unsolicited messaging.

### I. Advertising, growth and monetisation
- Separate Google AdSense (publisher monetisation) from Google Ads (paid acquisition) and social advertising.
- AdSense: account/site eligibility, policy diagnostics, ads.txt, placement review, consent, revenue reporting and invalid-traffic risk monitoring.
- Google Ads and social ads: campaign planning, audience hypotheses, creative variants, tracking/UTM, landing-page review, conversion analytics and experiment reporting.
- Budget, bids, campaign activation, pause/resume and spend changes require explicit approval with amount, currency, duration and account clearly shown.
- No invalid clicks, artificial traffic, deceptive placements, policy evasion or guaranteed revenue claims.
- Attribution, CAC, conversion, ROAS and incrementality reporting with confidence and data-source labels.

### J. Spotify, music discovery and curation
- Official Spotify developer integration with read-only discovery and catalogue research as the initial mode.
- Artist/release monitoring, metadata checks, editorial context, genre/mood/scene mapping and release calendar.
- Playlist intelligence: RADARMusic themes, sequencing, flow, descriptions, cover briefs, update recommendations and curator notes.
- Artist catalogue and release tracking; authorised playlist creation/editing only when supported and explicitly approved.
- Streaming and playlist analytics only where provider permissions and API terms allow.
- Music rights, credits, metadata quality and takedown/escalation workflows.
- No guaranteed placements, stream counts or manipulation of plays/followers.

### K. Artist relations, A&R and portfolio development
- Artist/manager/label/contact CRM with consent, relationship history, source and access controls.
- Submissions intake, demo and EPK review, artist discovery, shortlist, scoring rubric and human decision.
- Artist development plans, brand story, positioning, audience, release strategy, content plan and milestones.
- RADARMe artist home-base/portfolio, EPK generation, asset library, release feed and artist-owned profile.
- Service onboarding, contracts/briefs, documentation, approvals, delivery tracking and outcomes.
- Collaboration matching and opportunity tracking; rights and consent checks before sharing material.
- No automated signing, representation promises or rights transfers.

### L. Editorial, charts and cultural intelligence
- ICARUS trend intelligence for Nigerian/African music, scenes, culture, artists, releases and industry developments.
- Editorial research, source verification, interview preparation, fact-checking, copy editing and article briefs.
- RADARCharts chart methodology, eligibility rules, data lineage, anti-manipulation and corrections policy.
- Chart data ingestion from licensed/authorised sources; reproducible calculations, snapshots and audit trail.
- Artist profiles, release histories, archive, citations, correction requests and editorial calendar.
- Clear distinction between editorial judgment, measured chart data, third-party claims and AI-generated suggestions.

### M. dUMb podcast and broadcast operations
- Episode planning, show rundown, guest CRM, consent/releases, booking drafts and recording readiness.
- Studio input map for two-person anchor/guest and 5–6 simultaneous RØDE microphones; multitrack routing, instrumental playback, harmonies and monitoring.
- OBS scene/transition/control profiles, recording health, local backups and recovery.
- Audio ingest, sync, noise repair, editing, speaker labelling, transcript, chapters and clip candidate detection.
- RADAR Sonic mastering and QC: loudness target (−16 LUFS where appropriate to the delivery platform), true peak, clipping, phase, noise, intelligibility and export validation.
- Background bed/music ducking that follows vocal momentum; rights-safe music and stems.
- Artwork, titles, descriptions, metadata, RSS validation and distribution adapters.
- Clip packages for authorised YouTube, TikTok, Instagram and other channels; platform-specific aspect ratios and captions.
- Episode release, guest emails and public distribution require approvals and rights clearance.
- Analytics for retention, downloads, audience growth and clip performance.

### N. Email, submissions and communications
- Verify actual inbound and outbound capability for each REM mailbox; forwarding is not proof of send capability.
- Secure mailbox connector, sender identity, OAuth scopes, sync boundaries and audit.
- Triage submissions, artist inquiries, service requests, press, partnerships, podcast guests, billing and security reports.
- Draft replies, acknowledgement templates, follow-up queues, mailouts and newsletters.
- Consent, suppression lists, unsubscribe, bounce/complaint handling, deliverability and sender reputation.
- Human review before external email or bulk send; recipient and content preview, rate limit and send receipt.
- Preserve submission provenance and prevent cross-artist data leakage.

### O. Creative studio and asset intelligence
- Brand asset library for approved logos, fonts, colours, templates, motion assets, cover art and campaign creative.
- RADARCharts identity/token system and brand consistency checks.
- Image, animation, video and design tool adapters with explicit rights/licensing and output provenance.
- Brief-to-asset workflows, versioning, review, feedback and approval.
- Campaign asset resizing, subtitles, safe areas, accessibility and platform variants.
- No claim that generation/editing services are connected until a live authorized adapter is verified.

### P. RADAR Sonic and audio intelligence
- Audio analysis and production knowledge base; waveform/spectral/loudness/phase/tempo/key analysis.
- DSP tools for cleanup, restoration, mastering, stem workflows and QC.
- Browser audio engine and low-latency preview where supported.
- Reference-track comparison with lawful user-provided or licensed material.
- Export presets, technical reports and repeatable test fixtures.
- Integrate with dUMb, RADARMe and artist services without conflating analysis with rights clearance.

### Q. Halo OS, RADAR Everywhere and immersive interfaces
- Halo OS as a portable, big-screen/TV-first interface; first target USB/HDMI host, with hardware compatibility documented.
- Reuse the approved RADARSite/Radar Matrix neural-brain visual language and design tokens as the ambient interface source.
- Operator Screen, Cloud Computer and browser extension as separately scoped, permissioned surfaces.
- RADAR Everywhere browser extension: cross-browser support, safe page context capture, opt-in actions, clear permissions and local privacy controls.
- 3D navigation, immersive rooms, voice interaction and device-aware layouts as optional surfaces over the same secure APIs.
- Device pairing, session control, offline state and remote command security.
- No remote computer control until the trusted host, user consent, session binding and action audit are implemented.

### R. Data, analytics and research
- Unified event taxonomy and source-of-truth metrics across web, social, ads, Spotify, artist services and dUMb.
- Dashboards with definitions, time windows, currency, attribution limits and source links.
- Cohort, funnel, retention, campaign and service-performance analysis.
- Data quality, lineage, reconciliation, anomaly detection and freshness monitoring.
- Research agent with evidence ledger, citations, confidence and reproducible methodology.
- Export APIs and privacy-safe aggregate reporting.

### S. Business, finance, rights and governance
- REM entity and brand structure, service catalogue, approved pricing/rate cards and commercial terms.
- Revenue, expense, campaign budget, project cost, provider spend and cost-per-output reporting.
- Invoice/quote/request tracking and payment reconciliation only through approved systems.
- Contracts, consent, rights, splits, credits, licences, release forms and takedown workflows.
- Nigerian and cross-border operational considerations; professional review for legal/tax matters.
- Role-based access, data classification, retention, export, deletion, incident and compliance registers.
- No autonomous financial transfers, contract acceptance, rights transfer or legal commitments.

### T. Platform reliability, security and continuity
- Production-grade authentication/OIDC, MFA, founder recovery, RBAC/ABAC and workspace isolation.
- Secret manager and encrypted token vault with rotation, revocation and leak prevention.
- Threat model, dependency and supply-chain scanning, secure headers, CSRF, SSRF, injection and webhook replay controls.
- D1/R2/Queues/Workflows/Durable Objects used only where justified; schema migrations, backups, restore drills and data export.
- Idempotent jobs, leases, retries, dead-letter queues, concurrency limits, cancellation, circuit breakers and rate budgets.
- Structured logs, traces, metrics, uptime, latency, error budgets, alerting and incident runbooks.
- Staging/prod separation, rollback, deployment evidence and emergency stop.
- Disaster recovery, founder access recovery, continuity plan and periodic restore exercises.

### U. Control Centre and operator experience
- Replace local/demo-only data with authenticated, live API-backed views.
- Executive overview, project/repository explorer, agent workforce, skills/knowledge, tasks/approvals, connectors/permissions, social inbox, website/services, advertising, Spotify, podcast, email, artist CRM, editorial/charts, analytics, security and audit.
- Global command/search, activity feed, notification centre, task detail, evidence panel and approval review.
- Honest state labels: DEMO, LOCAL, IMPLEMENTED, TESTED, CONNECTED, AUTHORIZED, DEPLOYED, VERIFIED, DEGRADED, UNAVAILABLE.
- Responsive mobile-first layouts and accessible keyboard/D-pad/TV navigation where relevant.
- Settings for workspace, users, models, budgets, integrations, agent policy, retention and notifications.
- Never display simulated records as live operational data.

## 4. Integration priority register

Build and verify one provider at a time. Suggested order:

1. GitHub read-only: repository and CI intelligence; then branch-scoped write preparation.
2. Cloudflare read-only account/resource inventory and health; deployment only after separate staging authorization.
3. Instagram @remradar read-only identity/consent pilot; then approved read capabilities; mutation scopes later.
4. RADARSite/website read and content preview; production publishing remains approval-gated.
5. Email read/triage and draft; verify outbound mailbox before send capability.
6. Spotify read-only catalogue/research; curation preparation; playlist mutation only after explicit approval.
7. dUMb local media pipeline and RSS validation; distribution adapters after rights and account authorization.
8. AdSense reporting/policy monitoring; Google Ads and social ad read/report; spend and campaign mutation separately approved.
9. Analytics sources and project management connector.
10. Creative/image/video/audio provider adapters as required by validated workflows.

Do not create a connector merely because a provider is popular. Add it when a real workflow, supported API, permission model, data contract and owner exist.

## 5. Delivery phases and exit gates

### Phase 0 — Truth and inventory
- Reconcile this roadmap with all existing architecture docs, registries, code, tests and live infrastructure.
- Correct stale Supabase/Vercel and version/status statements where contradicted by verified current decisions.
- Build canonical project, repository, account, domain and deployment inventory.
- Assign a status and evidence link to every capability.

**Exit:** no duplicate source of truth; every item is classified as implemented, partial, planned, blocked or not applicable.

### Phase 1 — Secure platform core
- Production identity and workspace security; token vault; approvals; audit; emergency stop.
- D1/R2 persistence, migrations, backup/restore, task/event durability and health.
- Model gateway health/cost receipts and bounded worker orchestration.
- CI gates, integration contract tests, security scans and staging deployment runbook.

**Exit:** staging-only end-to-end test proves authenticated read, durable task, approval pause, audited execution, verification and recovery. No production mutation enabled.

### Phase 2 — Real control plane and project intelligence
- Live Control Centre APIs; canonical project graph; GitHub read-only adapter; repository inventory.
- Agent/skill registry reconciliation; workforce scorecards; knowledge provenance and freshness.
- Founder approvals, notifications, audit viewer and operator runbooks.

**Exit:** founder can inspect actual projects, repos, agents, integrations, tasks and evidence without demo data.

### Phase 3 — RADARCharts operating workflows
- Website and service operations; @remradar read-only; artist submissions/CRM; email triage/drafts.
- Editorial and chart intelligence; content calendar; approved asset library.
- Analytics baseline and source lineage.

**Exit:** a real artist inquiry can be received, classified, assigned, drafted, approved and tracked without an unauthorized external action.

### Phase 4 — Music and media operations
- Spotify research/curation; RADAR Sonic analysis; dUMb production, mastering, clips, RSS and distribution.
- Artist portfolio/EPK and release intelligence.
- Rights, consent and distribution evidence.

**Exit:** one test release and one test episode can pass a complete internal workflow with all external release steps approval-gated.

### Phase 5 — Growth and monetisation
- AdSense diagnostics/reporting, paid campaign preparation, conversion analytics and audience growth.
- Budget guardrails, spend approvals and experiment review.
- Community operations and approved social actions.

**Exit:** reports and campaign plans are source-backed; no spend or publication can occur without an attributable approval.

### Phase 6 — Advanced surfaces and scale
- Halo OS, RADAR Everywhere, Operator Screen, trusted Cloud Computer, voice and immersive UI.
- Multi-workspace/brand expansion, more providers and agent departments.
- Performance, resilience, disaster recovery and cost optimisation.

**Exit:** each surface uses the same identity, policy, task, audit and evidence services; no privileged side channel exists.

## 6. Definition of done for every build item

A capability is not complete until all applicable evidence exists:
1. Product requirement and accountable owner.
2. Canonical data model and API/tool contract.
3. Permission scope and data classification.
4. Implementation with error, timeout, retry and cancellation behavior.
5. Unit, integration, security and acceptance tests.
6. CI result tied to exact commit.
7. Observability, audit event and operational runbook.
8. Documentation and recovery/rollback path.
9. For providers: successful live connection check, verified granted scopes and owner-approved test.
10. For external actions: explicit approval, idempotency, receipt and post-action verification.

Use these labels precisely:
- **PLANNED:** described but not implemented.
- **IMPLEMENTED:** code exists; not necessarily tested.
- **TESTED:** named tests passed on a recorded commit.
- **CONNECTED:** a real provider connection check succeeded.
- **AUTHORIZED:** the required account scopes/permissions were granted.
- **DEPLOYED:** exact artifact is running in the stated environment.
- **VERIFIED:** end-to-end acceptance evidence confirms expected behavior.

A provider may be connected but not authorized for a requested action. A feature may be implemented but not deployed. Never collapse these states.

## 7. Immediate next engineering backlog

1. Establish a single canonical project registry and populate every known REM/RADAR project and repository with verified links and owners.
2. Reconcile the two skill/agent registries and workforce map; resolve schema/version drift and department lead gaps.
3. Audit the current 14 integration records against real code and tests; add missing provider families only after adapter contracts are defined.
4. Finish secure Instagram read-only pilot wiring and test it; do not request write scopes.
5. Replace Matrix Console demo/local data with live authenticated Control Centre APIs.
6. Complete production identity, durable state, token vault, Cloudflare resources and staging evidence.
7. Build website/service and GitHub project operations as the first real daily workflows.
8. Add email, Spotify, artist CRM, editorial/chart and dUMb workflows in the order defined above.
9. Add AdSense/paid advertising and analytics with strict spend approval.
10. Build Halo OS, browser extension and Cloud Computer only on top of the proven secure platform core.
11. Reconcile README, deployment docs, architecture docs, status badges and workflow descriptions with actual current state.
12. Publish a versioned release plan with milestone owners, dependencies, estimates and acceptance evidence.

## 8. Non-goals and prohibited shortcuts

- No promise of unlimited/free model APIs or perpetual free tiers.
- No scraping, credential sharing, password-based social automation or private undocumented APIs.
- No public exposure of private RADARMatrix services by default.
- No agent self-approval, hidden spending, unsolicited bulk messages, fake engagement or artificial traffic.
- No publishing, email send, playlist mutation, ad spend, contract/rights action, merge, production deploy, credential/permission change or destructive deletion without the required human authorization.
- No replacing verified evidence with mock data, screenshots or a green status badge.
- No coupling RADARMatrix deployment to RADARSite production.

---

**Master direction:** RADARMatrix should become the reliable operating brain of REM: one verified picture of the organisation, a specialist workforce that can reason and prepare work, secure connectors to the systems that matter, and an approval-aware execution layer that can carry approved work through to verified completion.

---

## 9. Project Intelligence layer (added 2026-12-20, commit 34b388d5)

**Status: IMPLEMENTED + TESTED (local, Node 22.18.0); CI-VERIFIED on 34b388d5.**

- `apps/mcp-server/src/runtime/project-intelligence.cjs` — read-only service over the
  canonical project catalogue: list, get, search (name/domain/classification/repository),
  relationship resolution (agents, skills, integrations), integrity issue detection
  (duplicate repository bindings, invalid references, stale/unverified records),
  evidence-gated delivery states, project→agent assignments, routing with escalation,
  and a health report that never fabricates GitHub state.
- `apps/brand-studio/server.mjs` — read-only `/api/projects*` routes; mutations rejected
  with 405, cross-workspace access rejected with 403.
- `apps/matrix-console/src/ProjectExplorer.tsx` — Project Explorer backed by the live
  API only; 11-state vocabulary (DEMO, LOCAL, PLANNED, IMPLEMENTED, TESTED, CONNECTED,
  AUTHORIZED, DEPLOYED, VERIFIED, BLOCKED, UNKNOWN).
- `tests/project-intelligence.test.mjs` — 26 checks; registered in the test runner.

**Still PLANNED:** wiring the GitHub read-only adapter into `/api/projects/:id/health`
for live repository metadata, branches, commits, PRs, issues, workflow runs, releases
and dependencies; per-project agent assignment records in the catalogue.
