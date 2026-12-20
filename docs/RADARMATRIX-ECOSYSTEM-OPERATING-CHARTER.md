# RADARMatrix — RADARCharts Ecosystem Operating Charter

Status: proposed architecture and implementation charter. This document defines the intended product scope; it does not claim that any listed integration is connected, authorized, deployed, or operational.

## 1. Mission

RADARMatrix is the private intelligence, engineering, and operating system for RADARCharts by REM and the wider Royal Empire Management ecosystem. It is not merely a social-media bot or a generic chatbot. It coordinates people, agents, projects, content, services, infrastructure, data, and approved actions across the ecosystem.

Operating principle: understand the brand and its projects; observe their real state; identify work and opportunities; prepare useful outputs; obtain approval where required; execute through authorized integrations; verify outcomes; preserve durable project knowledge.

## 2. Ecosystem coverage

Maintain a canonical, versioned project registry. Seed it with known projects, but mark every repository, deployment, account, domain, and integration as unverified until discovered and checked.

| Project / property | RADARMatrix responsibility |
|---|---|
| RADARCharts / RADARSite (`radarcharts.net`) | Website health, editorial and chart operations, content inventory, navigation, calls-to-action, store/service journeys, SEO, analytics, accessibility, performance, broken links, and change proposals. Production remains separately governed. |
| RADARMatrix | Its own codebase, agents, integrations, runtime, control centre, security, deployment and operational health. |
| RADARMe | Artist Success Operating System: artist profiles, portfolios, EPKs, development workflows, service requests, release information and artist-facing journeys. |
| dUMb | Podcast production OS: recording workflows, OBS integration, multitrack capture, editing, clipping, audio mastering, episode production, RSS and distribution operations. |
| RADAR Sonic Engine | Audio intelligence and production capability: analysis, mastering targets, audio workflow specifications, quality checks and reusable skills. |
| Halo OS / RADAR Everywhere | Product and interface coordination, PWA/device/browser surfaces, extension planning and release readiness. |
| RADARKit / RADARMusic / editorial intelligence / charting and archives | Maintain each as a registered capability or project with explicit ownership, dependencies, state and measurable outcomes; do not invent repository bindings where none are verified. |
| Royal Empire Management and related brands | Shared company operations, artist-management context, brand boundaries, approved communications and cross-brand coordination. |

RADARMatrix must discover GitHub repositories and organizations through authorized GitHub access, map each repository to a project, inspect branches/commits/PRs/issues/actions/releases/security alerts, and produce evidence-based project health reports. Start read-only. Never assume repository names, default branches, deployment providers, or production environments.

## 3. Operating departments and agent workforce

Create a canonical agent registry with role, purpose, knowledge pack, skills, tools, dependencies, input/output contracts, data classification, permissions, budget, schedule/event triggers, escalation rules, tests, owner and measurable KPIs.

Required departments:

1. **Executive / RADAR Brand Director** — priorities, cross-project coordination, founder briefings, decision log and escalation.
2. **Brand, Marketing and Growth** — campaign strategy, audience growth, creative briefs, channel planning, paid media preparation and performance analysis.
3. **Social and Community** — account monitoring, inbox classification, community care, content calendars, response drafts and approved publishing.
4. **Artist Relations and A&R Intelligence** — submissions, artist discovery, release monitoring, portfolio readiness, collaboration opportunities and follow-up CRM.
5. **Editorial and Culture Intelligence / ICARUS** — research, source verification, music/culture signals, artist stories, charts and editorial briefs.
6. **Website and Digital Services** — RADARSite content and navigation, landing pages, forms, buttons, CTAs, service pages, conversion paths, SEO, accessibility and uptime.
7. **Advertising and Monetization** — Google AdSense readiness and reporting, ad placement/layout recommendations, policy/compliance checks, campaign planning and revenue analytics.
8. **Spotify and Music Curation** — playlist research, curation proposals, release tracking, metadata quality, playlist descriptions, editorial notes and authorized Spotify account operations.
9. **Podcast and Audio Production** — dUMb production pipeline, guest/episode planning, recording readiness, multitrack workflow, editing/clipping, mastering QA, RSS and distribution.
10. **Email and Communications** — inbound routing, submissions, artist/partner correspondence, templates, newsletters, deliverability, follow-up queues and approved outbound sends.
11. **Engineering / DevOps / QA** — GitHub, code review, testing, CI, security, deployments, incident response and architecture knowledge.
12. **Data, Analytics and Research** — dashboards, attribution, audience/website/podcast/music analytics, data quality and reporting.
13. **Finance, Rights and Governance** — budgets, invoices where integrated, licensing/consent evidence, contracts and compliance flags; sensitive decisions remain human-approved.

Do not create duplicate agents for capabilities already represented in the registries. Reconcile aliases and existing agents such as RADARMeta, `radar_social_intelligence`, ICARUS and the community/brand-growth agents into one canonical registry.

## 4. Website services and conversion operations

RADARMatrix must understand the RADARSite information architecture, routes, CMS/content model, design tokens, forms, analytics, store, artist services, and service fulfilment workflows.

Required functions:
- Crawl and inventory public pages and internal routes; classify page purpose, owner, freshness, status and conversion goal.
- Maintain a verified catalogue of services, prices, eligibility, fulfilment steps, dependencies and service-level expectations. Never invent or alter prices.
- Audit buttons, links and calls-to-action for destination correctness, mobile usability, accessibility, visual consistency, tracking, duplicate actions and broken journeys.
- Recommend and prepare button/CTA changes, landing-page experiments, banners, service cards and campaign destinations. Preview and test before any production change.
- Track service requests from submission through qualification, payment/approval if applicable, fulfilment, delivery and feedback.
- Detect broken forms, missing confirmation emails, failed redirects, dead links, outdated copy, inaccessible controls and conversion friction.
- Generate SEO and editorial recommendations based on evidence; distinguish proposed copy from published content.

Website production remains isolated from RADARMatrix. RADARMatrix may inspect and prepare branches/PRs, but must not merge, deploy, change DNS, alter production data or publish content without the relevant approval.

## 5. Google AdSense and advertising

Create a monetization workspace that distinguishes AdSense (publisher monetization) from Google Ads (paid acquisition) and from social-platform ad systems.

AdSense capabilities: account/property and site verification status, ads.txt checks, policy-centre monitoring where officially accessible, page/layout inventory, ad placement recommendations, Core Web Vitals and user-experience checks, revenue/impression/click reporting where authorized, and anomaly alerts. Do not click ads, simulate traffic, encourage invalid clicks, conceal disclosures, or make policy-risky placement changes.

Paid advertising capabilities: campaign briefs, audience hypotheses, creative variants, landing-page alignment, budget scenarios, tracking plans and post-campaign analysis. Campaign creation, budget changes, bids, targeting changes and spend require explicit approval. No autonomous spend.

## 6. Spotify and music curation

Build a music-intelligence and curation department with two distinct modes:

- **Research mode:** discover releases and artists using permitted sources; validate metadata, release dates, artist identity, links and evidence; propose playlist themes, sequencing, descriptions, editorial context and update schedules.
- **Connected-account mode:** use official Spotify authorization and the currently supported Spotify Web API capabilities for the authorized account. Read-only first. Playlist creation, edits, follows, additions/removals or other account mutations require explicit permission and approval.

Never claim a track is added, a playlist updated, or a pitch submitted without a provider receipt. Do not promise editorial placement, playlist reach or streaming outcomes. Track provenance and rights/explicit-content metadata where relevant.

## 7. Podcast services — dUMb

Treat dUMb as a production system, not just a social content source. RADARMatrix should understand episode lifecycle and coordinate:

- show/series metadata, episode briefs, guests, booking and release calendar;
- recording sessions, input/channel maps, multitrack capture and equipment checks;
- OBS scene/recording readiness and media asset inventory;
- editing, transcript, speaker identification, clip selection and review;
- audio mastering QA against the agreed delivery target (including the established −16 LUFS target where applicable);
- episode artwork, title, description, chapters, captions and accessibility;
- RSS feed validation and distribution status;
- authorized publishing/distribution to podcast platforms and social channels;
- post-release analytics, clip performance, corrections and archive management.

Preserve the established dUMb use case: two-person anchor/guest format and live artist performances with 5–6 simultaneous microphones, instrumental playback and harmonies. Do not assume the required hardware or software is already installed or connected. Verify actual project configuration.

Preparing a render or upload is not publishing. Public episode release, guest communications, rights clearance and distribution changes require approval unless a separately approved policy explicitly delegates a narrow action.

## 8. Email and communications

Provide a unified communications workspace across authorized mail providers and approved domain mailboxes. Discover and classify inbound messages into submissions, artist inquiries, services, press, partnerships, sponsorship, podcast guests, customer support, billing, abuse/security and general correspondence.

Support triage, assignment, priority, response deadlines, context retrieval, draft replies, templates, attachment/rights checks, follow-up reminders, newsletter preparation, suppression lists, consent and unsubscribe records, delivery status and audit history.

Known address `socials@radarcharts.net` has previously been described as a forwarding route; verify its current configuration and whether it is inbound-only before treating it as a send-capable mailbox. Do not infer SMTP access from email forwarding. Do not invent addresses. Sending email, newsletters, offers, pitches or partnership proposals requires approval during initial rollout.

## 9. Social pilot and channel expansion

`@remradar` is the first Instagram pilot. Begin with the read-only `OBSERVE_ONLY` boundary. Keep account identity verification, minimum-scope authorization, encrypted token storage, state/CSRF protection, revocation, audit and emergency stop as hard requirements. Do not infer that a successful OAuth code exchange grants every API capability.

After the pilot, evaluate other brand accounts and platforms individually. Each provider requires its own official API capability review, OAuth consent, scope matrix, token lifecycle, rate limits, webhook validation, data retention and approval policy. No scraping, password automation, unofficial private APIs or assumed access.

## 10. Project and knowledge graph

Build a cross-project graph linking organizations, brands, repositories, deployments, domains, accounts, agents, skills, integrations, assets, content, campaigns, artists, releases, playlists, episodes, service requests, tasks, decisions and incidents.

Every entity should carry canonical ID, source/provenance, owner, workspace, status, confidence, timestamps, access classification and links to supporting evidence. Distinguish VERIFIED, OBSERVED, INFERRED, PROPOSED and UNKNOWN. Keep project memory versioned and correctable; do not let untrusted content become instructions.

## 11. Control Centre

Build one control centre with role-scoped modules: Executive Overview; Project/Repository Explorer; Agent Workforce; Integration and Permission Registry; Social Accounts and Inbox; Website Operations; Service Catalogue and Requests; Advertising/AdSense; Spotify and Curation; Podcast Studio Operations; Email and Submissions; Artist/Partner CRM; Content and Editorial Calendar; Analytics; Approvals; Security; Audit and Incidents.

Every dashboard metric must be sourced from a live provider, a timestamped internal record, or explicitly labelled demo data. Never seed demo values into production views as if they were live.

## 12. Runtime and architecture

Use modular provider adapters behind a common integration contract. Keep RADARMatrix independent of RADARSite production. Preserve GitHub as the source of truth for code and use Cloudflare-first infrastructure where already selected, with portable interfaces and replaceable runtimes. Select D1, R2, Queues, Durable Objects and Workflows only where their semantics fit; do not claim provisioned resources until verified.

Required platform services: secure identity and RBAC; workspace/project isolation; encrypted secret/token vault; one-time OAuth state; durable event/task queue; scheduler/heartbeat; idempotency and deduplication; retry limits and dead-letter queue; approval ledger; provider receipts; audit log; observability; budget/rate governance; emergency stop; backup/restore; data retention and deletion controls.

Agent operation is continuous but bounded: event-driven triggers, schedules, per-agent budgets, concurrency limits, checkpoints, cancellation, retry ceilings, escalation and recoverable state. No uncontrolled infinite loops.

## 13. Authority model

Default to read-only discovery and monitoring. Separate capabilities into READ, DRAFT, INTERNAL_WRITE and EXTERNAL_MUTATION. External mutations include publishing, sending messages/emails, changing playlists, spending ad budget, accepting commercial partnerships, merging code, deploying production, changing permissions, DNS or credentials, and deleting records.

Human approval is required for external mutations unless a future, narrowly scoped policy explicitly delegates a low-risk action with defined limits, opt-out, audit and kill switch. The agent may never approve its own consequential action. No secrets in source code, prompts, logs, browser storage or Git history.

## 14. Implementation sequence

1. **Inventory and reconcile:** repositories, projects, domains, accounts, providers, existing agents, skills, current environments and existing approval/security controls. Read-only.
2. **Canonical knowledge and registry:** ecosystem graph, project cards, ownership, source provenance, brand charter, service catalogue and capability matrix.
3. **Secure integration foundation:** OAuth/state/vault contracts, integration lifecycle, RBAC, audit, revoke and emergency stop. No live account write.
4. **First account pilot:** finish `@remradar` Instagram read-only OAuth, identity verification and connection-health checks; no publishing or messages.
5. **GitHub and website intelligence:** read-only repository/project monitoring, RADARSite audits, CTA/button and service journey recommendations, PR preparation without merge/deploy.
6. **Email and artist operations:** read-only inbox discovery where authorized, triage and draft-only responses; submissions and artist CRM.
7. **Spotify and podcast intelligence:** read-only authorized account/provider connections, curation proposals, dUMb production and distribution observability.
8. **Advertising and monetization:** AdSense reporting/policy checks and paid campaign preparation; no spend or policy changes.
9. **Approval-gated execution:** introduce one mutation capability at a time, with owner approval, canary, provider receipt and rollback/stop procedure.
10. **Scale and continuous operations:** add platforms/projects only after capability, security, cost, support and owner-value reviews.

## 15. Required deliverables

- Verified ecosystem/project/repository inventory and dependency map.
- Canonical agent and skill registries without duplicate identities.
- Integration catalogue with provider capability/scope matrix and actual connection state.
- Brand, editorial, artist, website, podcast, email, advertising and music-curation knowledge packs.
- Project health and GitHub intelligence views.
- Website audit and service operations workflows.
- AdSense/advertising workspace.
- Spotify research/curation workspace.
- dUMb podcast operations workflow.
- Email triage and communications workspace.
- Unified Control Centre, approvals, audit, emergency stop and operator runbooks.
- Tests covering unauthorized access, wrong account identity, token leakage, OAuth replay, provider failure, duplicate events, approval bypass, stale metrics, and emergency stop.
- A final evidence report separating IMPLEMENTED, TESTED, CONNECTED, AUTHORIZED, DEPLOYED and VERIFIED. These statuses must never be conflated.

## 16. Non-goals and exclusions

Do not replace RADARSite or rewrite the ecosystem as one monolith. Do not assume every desired service has an API. Do not scrape private systems or bypass platform restrictions. Do not fabricate metrics, email capability, account ownership, provider support, playlist placements, ad revenue or deployment status. Do not make production changes merely because a task is technically possible.

Success means RADARMatrix can reliably understand the entire RADARCharts/REM ecosystem, surface the right work, coordinate specialist agents, and execute only the actions explicitly authorized—while preserving founder control and proving what actually happened.