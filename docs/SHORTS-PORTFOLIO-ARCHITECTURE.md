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


## 15. Shorts publishing cadence and controlled frequency experiments

The system must support configurable per-channel publishing capacity up to five Shorts per day, but must not interpret this as a YouTube ranking requirement or a mandatory quota. YouTube does not prescribe a minimum upload frequency, and no public evidence establishes that five uploads automatically receive five times the distribution. Frequency is an operational variable to test against audience response, quality, sustainability and channel-level economics.

Default pilot policy:
- Phase A: begin with up to three approved Shorts per day per pilot channel, only where the source supply and QA capacity support it.
- Phase B: after at least 14 days of stable production and review, test up to five per day for a further 14 days.
- Compare matched cohorts and report both total channel outcomes and per-Short outcomes. Keep the higher cadence only if incremental uploads add meaningful engaged-view volume, subscribers or other audience value without unacceptable deterioration in quality, retention, rights outcomes or production cost.
- The scheduler must support lower cadence, zero-upload days, pause windows and channel-specific limits. A failed quality or rights gate always overrides a scheduled slot.
- Do not extrapolate a result from one viral upload. Record experiment dates, treatment, baseline, sample sizes and confounding events.

The schedule is per channel and timezone-aware. A starting five-slot template may use widely spaced local-time windows (for example 09:00, 12:00, 15:00, 18:00 and 21:00), but these are test values only. After sufficient audience data exists, use the channel's YouTube Studio audience activity report and observed performance to tune windows. Publishing time may affect early audience availability; it is not a reliable long-term ranking lever.

The control plane must expose:
- target_daily_uploads (default 3 during pilot);
- max_daily_uploads (hard cap 5 unless owner changes policy);
- timezone;
- allowed publishing windows;
- minimum spacing;
- experiment phase and start/end dates;
- quality-based skip behaviour;
- pause/resume state;
- per-channel approval policy.

The system must never create artificial engagement, buy views/subscribers, coordinate invalid traffic, or use bots to simulate viewer activity.

## 16. Editorial packaging, copywriting and retention design

Each candidate must have a structured editorial package:
- audience promise and target viewer;
- factual thesis and source notes;
- one-sentence hook;
- context needed to understand the story;
- beat sheet with escalation and payoff;
- original narration/script;
- visual plan and shot/graphic list;
- on-screen text and captions;
- accurate title and concise description;
- relevant hashtags (not keyword stuffing);
- appropriate call-to-action;
- rights references and originality rationale.

Hook generation may create multiple alternatives, but selection must be based on truthfulness, clarity, audience fit and editorial strength. Reject misleading curiosity gaps, fabricated claims, invented quotations, false urgency and titles that promise a payoff the video does not deliver.

Suggested narrative structure (guidance, not a rigid template):
1. Hook: establish a compelling question, conflict, surprising fact or specific payoff immediately.
2. Context: supply only the information required to understand the subject.
3. Development: advance the explanation with meaningful new information; remove dead air and repetition.
4. Payoff: resolve the promise made by the hook.
5. Follow-on: invite a relevant discussion or point to a genuinely related next video without engagement bait.

Channel-specific editorial series should be configured independently (for example, character analysis for anime, tactical breakdowns for football, technique analysis for boxing, and film/story analysis for cinema). Reuse a series identity, not a repeated script or near-identical video. Each upload must make a distinct contribution.

Duration is an editorial choice. Test short single-idea pieces and longer explainers in separate cohorts; do not force every item into a fixed duration band or pad a story to reach a target. A longer Short must justify its runtime with additional context and payoff.

Metadata rules:
- Titles should accurately identify the subject and communicate the actual value.
- Descriptions should add context and relevant source/credit information where required.
- Hashtags should be few and relevant.
- Tags are not a substitute for strong editorial packaging; do not keyword-stuff.
- Do not misrepresent the source, outcome, people, events or plot.
- Track title/script versions to support controlled experiments.

## 17. Visual production and technical QA profile

Default delivery profile for the initial Shorts pipeline:
- vertical 9:16 composition;
- 1080 × 1920 output;
- MP4 container;
- H.264 video;
- AAC-LC audio at 48 kHz;
- preserve source frame rate where practical; use 30 fps or 60 fps only where the source and motion justify it;
- preserve aspect ratio and avoid unnecessary upscaling;
- keep essential faces, action, subtitles and graphics inside platform-safe regions;
- use legible captions with sufficient contrast and restrained line length;
- avoid visual clutter, repetitive zooms, decorative effects without editorial purpose, and excessive transitions.

Visual QA must inspect:
- orientation, resolution, frame rate and codec;
- aspect ratio and safe margins;
- black/frozen frames and corrupt segments;
- subject visibility and crop stability;
- subtitle timing, spelling, contrast and overlap;
- audio/video synchronisation;
- output duration and file integrity;
- duplicate/near-duplicate similarity;
- whether the visual plan actually supports the narration.

Channel templates must be distinct enough to establish editorial identity. Anime explainers may use original diagrams, timelines and character maps; sports analysis may use licensed/owned footage, tactical annotations and freeze frames; film explainers may use original graphics and authorised imagery. Do not assume that visual transformation alone grants rights to third-party footage.

## 18. Audio engineering and narration QA

The pipeline must treat intelligibility and consistent playback as core quality requirements. Apply processing conservatively and retain an unprocessed source for every narration asset.

Recommended processing stages:
1. source inspection and noise assessment;
2. gentle noise reduction only where needed;
3. high-pass filtering where rumble is present;
4. corrective EQ for intelligibility;
5. controlled compression to reduce excessive level variation;
6. de-essing where sibilance is distracting;
7. dialogue/music balance with automatic ducking;
8. true-peak limiting and final loudness measurement;
9. listening QA on headphones and representative phone speakers.

Initial internal QA guardrail: target a clean, consistent dialogue-forward mix and keep true peak at or below -1 dBTP. Do not treat this as an official YouTube ranking requirement or impose a single integrated-LUFS value across every source. Store measured integrated loudness, loudness range, true peak, codec, sample rate and processing profile so results can be compared and tuned. Avoid clipping, pumping, harsh sibilance, excessive bass, audible noise and music masking speech.

Narration can be human or synthetic where permitted, but the system must not equate synthetic narration with originality. Scripts, analysis and editing must provide substantive value. Apply required synthetic/altered-content disclosures when platform policy requires them. Music must be owned, licensed or used under a valid platform permission covering the specific use. A Content ID claim or music restriction must trigger a hold and review rather than an automatic substitution that could change the editorial meaning.

## 19. Analytics definitions and optimisation loop

Keep platform-defined metrics separate from internal heuristics. In particular:
- Public Shorts views are not interchangeable with engaged views.
- Since YouTube's 2025 Shorts view-counting change, a view can count when a Short starts or replays without a minimum watch-time requirement; engaged views remain a deeper measure of viewers who chose to continue watching and are relevant to Shorts YPP eligibility and revenue calculations.
- Capture viewed-versus-swiped-away / chose-to-view measures where exposed in YouTube Analytics.
- Capture engaged views, average view duration, average percentage viewed, likes, comments, shares, subscribers gained, returning viewers where available, traffic sources and revenue metrics after monetisation.
- Do not infer that a high public view count alone indicates strong retention, monetisation eligibility or revenue.

Collect snapshots at approximately 24 hours, 72 hours, 7 days and 28 days as internal reporting checkpoints. Late distribution can occur; do not freeze a video's evaluation at one checkpoint.

Optimisation rules:
- weak viewed-versus-swiped-away result: test a clearer, more immediate and accurate opening;
- strong initial choice but weak retention: inspect context, pacing, structure, narration and payoff;
- strong retention but weak subscriber conversion: improve channel promise, series continuity and relevance of the follow-on;
- high shares/comments: investigate the topic and audience motivation; do not assume every viral topic is repeatable;
- high reach but weak engaged views: distinguish starts/replays from sustained viewing;
- declining results at higher cadence: inspect audience overlap, topic saturation, quality drift and production capacity before increasing volume again.

Run controlled experiments where feasible: change one major variable at a time (hook style, duration cohort, narration style, visual treatment or publishing window). Use adequate sample sizes and compare like with like within the same channel and content category. Internal candidate scores must be labelled as heuristics; they must never be presented as YouTube's secret ranking formula.

## 20. Monetisation and unit economics

The product objective is sustainable, policy-compliant revenue, not vanity metrics. Track each channel independently because eligibility, audience composition, rights exposure and monetisation performance are channel-specific.

Dashboard fields should include:
- valid public Shorts views and engaged views as separately labelled metrics;
- subscriber count and subscriber growth;
- progress to the applicable YPP eligibility thresholds;
- channel monetisation and policy status;
- estimated and finalised Shorts revenue and RPM when available;
- long-form watch hours and related-video contribution where applicable;
- production cost per Short;
- cost per engaged view;
- cost per subscriber gained;
- revenue and contribution margin by channel, format and production cohort;
- claims, restrictions, takedowns and other rights incidents.

Do not hard-code YPP thresholds as permanent constants. Store them as versioned policy configuration and re-verify against current official YouTube Help documentation before launch and periodically thereafter. Eligibility thresholds, feature availability and payment rules may change and may differ by programme tier and country. Shorts Feed watch hours do not count toward the long-form public watch-hour threshold.

The system must not promise earnings or forecast revenue solely from public views. Shorts ad revenue is allocated under YouTube's Shorts monetisation model; revenue per view is not a fixed guaranteed rate. Keep long-form explainers and other legitimate revenue routes available as separate strategies, not as a way to disguise repetitive Shorts.

## 21. Expanded acceptance tests for the Shorts operating system

Add automated tests for:
1. Configurable per-channel cadence, with default pilot target of three and hard operating cap of five.
2. Scheduler spacing, timezone handling, pause windows and zero-upload days.
3. Quality/rights failures overriding any scheduled upload slot.
4. Experiment metadata and matched-cohort analytics for three-versus-five daily cadence.
5. Hook/script package validation, title accuracy and duplicate/near-duplicate detection.
6. Video profile, safe-area, subtitle, frame-integrity and audio/video-sync checks.
7. Audio measurements, true-peak guardrail and dialogue/music ducking validation.
8. Platform metric storage that distinguishes public views from engaged views.
9. Analytics snapshots and per-channel reporting.
10. Monetisation policy configuration with effective dates and source-verification metadata.
11. Unit-economics reporting without treating estimated revenue as finalised payment.
12. No artificial engagement, invalid traffic, credential leakage or cross-channel token use.

## 22. Research and policy maintenance

YouTube product behaviour, API quotas, monetisation eligibility, copyright guidance and disclosure rules can change. Keep a policy register with:
- policy topic;
- official YouTube Help / Developer documentation URL;
- date checked;
- effective date if stated;
- affected feature or workflow;
- implementation rule;
- next review date.

Prioritise official YouTube Help and YouTube Developer documentation for platform rules. Creator anecdotes and third-party studies may inform experiments but must not override official requirements or be represented as algorithm guarantees. Do not encode claims about secret ranking weights, fixed ideal posting times, guaranteed viral durations or guaranteed earnings.



## 23. Naruto Shippuden Fight Archive: canonical-only editorial mode

The initial anime pilot is narrowed to Naruto Shippuden fight scenes only. This is a dedicated fight-archive format, not a general anime highlights channel.

### Scope lock
- Include fight scenes and meaningful combat sequences only.
- Exclude general episode recaps, character biographies, non-combat dialogue, emotional scenes, training discussions without a fight, lore-only explainers, reaction compilations and unrelated anime content.
- Do not mix original Naruto, Boruto, films, games, OVAs or other franchises into this Shippuden sequence unless the owner explicitly expands scope.
- Treat the canonical main-story sequence as the default editorial order. Identify anime-only/filler material separately; do not silently mix it into the canonical sequence.
- Where an encounter spans multiple episodes, maintain one fight record with episode ranges and scene segments, while retaining the original episode chronology.
- Do not jump ahead to a later famous battle because it is more likely to trend. The archive progresses in story order from the beginning of Naruto Shippuden.
- Do not invent a fight, episode number, chronology, combatant, outcome or scene timestamp. Uncertain records remain unverified and cannot enter the production queue.

### Fight archive data model
Each fight record should include:
- stable fight_id;
- franchise and series = Naruto Shippuden;
- canonical_order_index;
- arc and arc_order_index;
- episode_number_start and episode_number_end;
- episode_title(s), verified against a reliable episode guide;
- combatants and affiliation at the time of the encounter;
- fight_status (planned, research_pending, verified, rights_pending, cleared, produced, published, blocked);
- canon_classification (manga-canon adaptation, mixed canon/filler, anime-only/filler, uncertain);
- concise factual fight synopsis;
- source references and verification date;
- permitted footage/source asset references and rights record;
- scene-level timestamps only when verified from a lawfully accessible source;
- production history, published video IDs and analytics.

### Canonical sequencing rules
1. Establish the Shippuden episode/arc chronology from reliable episode references before building the fight list.
2. Verify whether each fight belongs to the manga-canon story, mixed canon/filler material or anime-only material.
3. Preserve episode order even when a fight is split across episodes. Filler fights remain in the archive in their broadcast position and are visibly classified as anime-only/filler.
4. Where the anime expands a canon fight with additional scenes, retain those scenes in their actual episode position and label the classification accurately.
5. Maintain a visible archive progress state so the next production job continues from the earliest eligible, unpublished fight rather than selecting a later fight out of order.
6. A skipped, unavailable or rights-blocked fight remains visible in the archive with its reason; the system must not silently jump over it and misrepresent the archive as complete.
7. The owner may explicitly authorise a separate non-chronological trend experiment, but it must be labelled as a separate series and must not alter canonical archive progress.

### Production format
The primary deliverable is a fight-focused Short. Each candidate should preserve enough setup and outcome context to avoid misleading viewers. Original editorial additions may include concise narration, tactical/character analysis, fight context and an original conclusion. The edit must not imply that a sequence happened differently from the episode.

Potential original editorial angles include:
- the tactical turning point in the fight;
- how a combatant adapted;
- a technique and its narrative significance;
- the consequence of a decisive exchange;
- how the encounter advances the canon story.

These angles are optional editorial treatments, not permission to reproduce the underlying footage. A clip-only edit, crop, speed change, subtitles, looping, or music overlay does not by itself establish originality, copyright permission or monetisation eligibility.

### Rights and source restrictions
- Do not download, scrape or extract episodes from unauthorised streaming sites, bypass DRM, defeat access controls or use unofficial mirrors as an assumed lawful source.
- Use owner-supplied media, licensed footage, explicit written permission, or other sources whose rights and intended commercial use have been verified.
- A rights record must cover the actual footage, audio, territory, platform, duration, monetisation and editing permissions required for the planned release.
- If no lawful footage source is available, the fight can still be catalogued and researched, but the footage clipping job must remain blocked. The system may instead prepare an original analysis using assets the channel is authorised to use.
- Copyright clearance and YouTube reused-content monetisation eligibility are separate checks. Passing one does not imply passing the other.

### Acceptance tests
1. Naruto Shippuden is the only anime series accepted by this channel's initial scope.
2. Non-fight content is rejected from the fight production queue.
3. Canonical order is monotonic; later fights cannot publish ahead of earlier eligible archive entries without an explicit, separately labelled owner override.
4. Multi-episode fights preserve episode ranges and chronology.
5. Canon classification and source references are mandatory before a fight is marked verified.
6. Unknown episode numbers, timestamps or fight order cannot be fabricated.
7. Rights-pending or blocked footage cannot be extracted for publishing or uploaded.
8. Archive progress survives restarts and records blocked/skipped entries with reasons.
9. Published fight records link to the correct source episode metadata and YouTube video.
10. The channel's performance analytics remain scoped to fight-scene content and do not silently broaden the editorial remit.


### Opening arc seed and loop treatment
The first archive seed contains 33 fight candidates in the Kazekage Rescue Mission arc (Shippuden episodes 1–32), discovered from an unofficial fight index and stored in episode order. These records are not yet fully verified: each requires scene-level episode review and canon classification. The index is a discovery aid, not an official rights source or a guarantee that every candidate qualifies as a distinct Short.

Looping is an optional edit treatment, not a separate content category. Where the action supports it, the editor may create a seamless loop with a natural visual/audio transition. Do not repeat footage to manufacture duration, obscure an outcome, or mislead viewers. The loop treatment must preserve context and must pass the same rights, originality and QA gates as every other edit.
