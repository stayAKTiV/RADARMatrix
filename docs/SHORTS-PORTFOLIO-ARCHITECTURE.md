# RADAR Shorts Portfolio — Architecture and Delivery Contract

**Status:** design baseline / implementation gate  
**Owner:** RADARCharts by REM  
**Control plane:** RADARMatrix  
**Media plane:** dUMb, subject to adapter audit  
**Publishing:** YouTube Data API v3, one separately authorised channel identity per channel  
**Initial mode:** human-approved; no autonomous publishing

## 1. Product objective

Operate a portfolio of specialised YouTube Shorts channels without treating them as one mixed-content channel or maximising upload volume. Each channel has its own editorial identity, audience, rights policy, source library, publishing calendar, analytics cohort, and channel-level authorisation.

The system is quality-first: research → rights clearance → editorial decision → production → QA → approval → schedule → publish → verify → measure. A failed or uncertain gate stops the item; it is not silently bypassed.

## 2. Portfolio registry

The initial proposed portfolio is nine channel concepts. These are channel records, not a commitment to launch all nine at once.

| ID | Editorial vertical | Initial content lanes |
|---|---|---|
| football | Football | match context, tactics, player stories, historical moments |
| wrestling | Wrestling | rivalry storytelling, character analysis, match breakdowns |
| boxing | Boxing | fight analysis, boxer profiles, historic context |
| naruto | Naruto | character arcs, lore, battle analysis, theories |
| bleach | Bleach | character arcs, lore, battle analysis, theories |
| attack-on-titan | Attack on Titan | mysteries, character decisions, plot analysis |
| hollywood | Hollywood | film explanations, character analysis, scene context |
| nollywood | Nollywood | film explanations, cultural context, character analysis |
| korean-cinema | Korean cinema | film/drama explanations, character analysis, plot analysis |

Every channel record must include: stable channel ID; channel purpose; target audience; territory/language; allowed formats; prohibited formats; source policy; rights policy; brand kit; voice/narration profile; caption style; upload cadence; timezone; OAuth connection reference; status; launch stage; and owner approval policy.

Do not create or connect nine channels by default. Channel creation and OAuth connection are separate owner-authorised setup actions.

## 3. Portfolio strategy and rollout

### Stage 0 — foundation
Build the registry, source/rights ledger, editorial workflow, production adapter contract, approval queue, per-channel OAuth boundary, audit log, and analytics data model. Use fixture data and dry-run publishing until the complete test path passes.

### Stage 1 — two-channel pilot
Select two channels only after a source-rights review and a realistic content supply check. Recommended candidates for pilot testing are one anime analysis channel and one sports analysis channel, provided each has lawful source material. Publish a deliberately small test batch (for example, up to three Shorts per channel per week) for six weeks. This is an internal experiment, not an algorithm requirement.

### Stage 2 — evidence review
Review each channel separately at 24 hours, 72 hours, 7 days and 28 days. Evaluate viewed-versus-swiped-away, engaged views, average view duration, average percentage viewed, shares, comments, subscribers gained, production effort, rights incidents and audience fit. Compare like-with-like cohorts; do not compare a new channel directly against a mature one.

### Stage 3 — controlled expansion
Expand only a channel that has a repeatable content supply, passed rights checks, reliable QA, stable production and positive audience signals. Add one channel at a time. Keep underperforming or rights-constrained channels paused rather than filling their calendars.

No system-wide target should force every channel to publish daily. A channel can publish zero items when no candidate passes quality and rights gates.

## 4. Editorial formats

Each channel supports two related formats:

1. **Explainer/storytelling:** original script, context, analysis, narrative and a clear payoff. Visuals must be licensed/authorised, owned, public-domain where verified, or otherwise legally cleared for the intended use.
2. **Scene/moment commentary:** a specific moment is used only where its source and rights status permit the intended use; the edit adds meaningful original commentary, criticism, analysis or educational context. Captions, crops, speed changes, filters or music alone do not convert a repost into original work.

The editorial planner should produce a candidate brief containing: thesis; audience promise; source facts; original angle; opening hook; beat sheet; script; visual plan; narration plan; CTA; citations/source notes; and rights evidence. A script must not fabricate dialogue, scenes, facts or quotations.

## 5. Rights and source governance

A rights record is mandatory for every imported media asset and must include: asset ID; source URL/provider; title/work; rightsholder if known; uploader; acquisition date; permitted use; monetisation permission; territory; duration/expiry; attribution requirements; licence evidence; restrictions; and reviewer.

Statuses:
- GREEN: documented permission/licence or verified public-domain/owned status covers the intended use and monetisation.
- AMBER: uncertain scope, territory, rightsholder, fair-dealing/fair-use question, platform remix terms or incomplete evidence; human legal/editorial review required.
- RED: prohibited, denied, expired, unknown with no review path, or rights-holder takedown/claim requiring hold.

No AMBER or RED item can enter rendering for publication. Rights clearance and YouTube reused-content monetisation eligibility are separate checks. A licence does not guarantee YPP eligibility; original value does not itself grant copyright permission. Never encode a supposed safe number of seconds.

Sports broadcasts, wrestling footage, boxing broadcasts, anime episodes, studio films and streaming dramas are high-risk source categories unless a licence or other valid permission is documented. Do not automate downloading from streaming services or bypass DRM/access controls. Use official APIs, licensed libraries, owner-supplied files, creator permissions, public-domain sources with verification, or platform-native remix permissions within their actual scope.

## 6. RADARMatrix control plane

RADARMatrix owns orchestration, policy, identity boundaries, durable job state and auditability. It should expose bounded services for:
- portfolio and channel registry;
- source intake and provenance;
- rights ledger and review decisions;
- editorial research and candidate scoring;
- production job orchestration;
- QA results;
- human approval and rejection;
- per-channel publishing authorisation;
- schedule and publication verification;
- analytics ingestion and cohort reporting;
- channel pause/resume and incident handling.

The existing RADARMatrix specialist registry is plan-only and its documented contract states that skills do not grant execution capability. Therefore, do not assume an agent profile can execute work merely because it is registered. Add explicit, separately authorised adapters and job state transitions. Do not bypass existing authentication, RBAC, workspace isolation, immutable decision/audit records or authority-boundary tests.

Suggested specialist roles (profiles are not tool permissions):
- Portfolio Strategist
- Channel Editor (one isolated instance/context per channel)
- Rights & Provenance Reviewer
- Researcher / Fact Checker
- Scriptwriter
- Clip & Moment Analyst
- Production Director
- QA / Policy Reviewer
- Publishing Operator
- Analytics Analyst

The Portfolio Strategist may allocate capacity and compare channel performance; it cannot override channel-specific rights, approval or OAuth boundaries.

## 7. dUMb media-plane adapter

dUMb should be treated as a media engine, not the portfolio's policy authority. Repository inspection found a recent dUMb clipping MVP commit (`37a7923eec698154ba35822c3f1e31f43649c8b0`, 2026-12-18). It mounts a local clipping studio and a loopback-only FastAPI sidecar. The sidecar is explicitly a sandbox preview: in-memory jobs, temporary local files, no durable job store, authentication, multi-user isolation, quota management or distributed worker. Its current UI exposes 30/60-second sequential cuts and portrait/landscape/square output; face analysis uses aggregate sampled face bounds and falls back to padded framing, rather than active-speaker tracking or diarisation. It is not a production multi-channel media service. Before integration, inspect its current main branch, build system, supported media inputs/outputs, FFmpeg orchestration, audio pipeline, clip/timeline model, worker execution, storage assumptions, and test coverage.

Define a versioned adapter contract rather than hard-coding assumptions about current dUMb endpoints:

Input: job ID, source asset references, time ranges, target channel profile, script/narration assets, caption data, visual instructions, audio mix instructions, output profile and rights decision ID.

Output: job ID, render status, output asset reference, duration, dimensions, codec, frame rate, audio loudness/codec, caption file, thumbnail, render logs, warnings, and checksums.

Required output profile: vertical 9:16, 1080×1920, H.264 video and AAC audio unless YouTube's current accepted upload requirements or a channel-specific test justify another profile. Validate safe margins, captions, loudness, clipping, black frames, duration, frame integrity, audio/video sync, and file integrity. Preserve source provenance and edit decision list.

If dUMb cannot support a job type, use a separate worker behind the same adapter contract. Do not couple RADARMatrix to a particular rendering implementation.

## 8. Publishing and channel isolation

Use YouTube Data API v3 with OAuth 2.0. Every channel connection is an independent authorisation record. A publishing job must specify exactly one channel ID and resolve to that channel's authorised credential reference. Never use one channel's token as a portfolio-wide credential.

Publishing sequence:
1. Validate channel status and OAuth health.
2. Validate rights, metadata, visibility and disclosure fields.
3. Upload as private/unlisted according to the approved workflow.
4. Verify returned video ID and persisted status.
5. Apply scheduled publication only after all checks and approvals pass.
6. Re-fetch the video and verify the final status/time.
7. Record the outcome and API errors in the audit log.

Use resumable uploads, idempotency keys, duplicate detection, quota monitoring and bounded retries. Do not log access tokens or refresh tokens. Encrypt tokens at rest and restrict access by channel. A failed upload must not cause a duplicate on retry.

Initially require a human to approve every public release. Automatic scheduling may be enabled later only for a channel after an explicit policy decision, and only for GREEN-rights items that pass every QA gate. Publishing, changing channel permissions, or connecting accounts always requires owner authorisation.

## 9. QA and policy gates

Every candidate must pass:
- source provenance and rights status;
- factual verification and spoiler/context checks;
- originality and meaningful-value review;
- no misleading title/thumbnail or fabricated quotes;
- audio/video technical validation;
- captions/transcript review;
- channel-brand and audience fit;
- platform policy and synthetic-media disclosure review where applicable;
- duplication and near-duplicate detection;
- human approval.

Any failed or uncertain gate moves the job to HOLD with a reason and reviewer. No agent can self-approve its own high-risk rights or policy decision.

## 10. Analytics and learning

Store analytics by channel, video, format, source category, topic, script structure, length cohort, publishing window and experiment ID. Keep platform metrics distinct from internal scores.

Use internal scoring only to prioritise editorial candidates; label it as an internal heuristic, never as YouTube's ranking formula. Optimise for viewer satisfaction and repeatable value, not raw upload count. Do not infer causality from one viral Short. Run one controlled variable test at a time where possible.

## 11. Minimum data entities

- Portfolio
- Channel
- ChannelCredentialReference
- ChannelPolicy
- Source
- MediaAsset
- RightsRecord
- ResearchBrief
- StoryCandidate
- ScriptVersion
- ProductionJob
- RenderArtifact
- QACheck
- Approval
- PublishJob
- PublishedVideo
- AnalyticsSnapshot
- Experiment
- AuditEvent
- Incident

All records are workspace-scoped. Store media in object storage, not relational rows. Store references, hashes, metadata and audit events in the database. Keep secrets in a secret manager, never in repository files.

## 12. Acceptance tests

The first end-to-end milestone is complete only when:
1. Two channel records can be created with distinct policies.
2. A source asset cannot proceed without a rights record.
3. AMBER and RED assets are blocked from publication.
4. A script and visual plan can be created and versioned.
5. A production job can be sent through a mock dUMb adapter and return a validated artifact.
6. QA failures place the item on HOLD.
7. An authorised reviewer can approve or reject an item.
8. A mock YouTube adapter proves channel isolation and idempotent retry.
9. Real OAuth is connected only through an owner-approved channel connection flow.
10. A private test upload can be verified before any public schedule is enabled.
11. Analytics are stored and reported per channel.
12. Audit records capture every state transition and approval.

## 13. Explicit non-goals for the first milestone

- Launching all nine channels.
- Bulk downloading or reposting copyrighted clips.
- Scraping or bypassing streaming services.
- Automatically publishing unreviewed content.
- Sharing OAuth tokens between channels.
- Creating public account-registration or multi-tenant SaaS features.
- Deploying production workers or changing existing Render services before local/CI acceptance tests pass.

## 14. Build sequence

A. Audit RADARMatrix and dUMb current source and tests.  
B. Add portfolio/channel schemas and policy validation.  
C. Add rights/provenance ledger and fail-closed checks.  
D. Add editorial candidate and script workflow.  
E. Define and test dUMb adapter with mock worker.  
F. Add QA and approval state machine.  
G. Add YouTube adapter in mock mode, then owner-approved OAuth.  
H. Add per-channel scheduling, verification and analytics.  
I. Run two-channel pilot; review evidence before expansion.

**Deployment gate:** no production deploy, public upload, OAuth connection, channel creation, or automatic publishing is implied by this design document or branch creation.
