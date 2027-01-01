---
name: project-core-intelligence
description: Deep project reconnaissance and living technical knowledge skill. Use before substantial changes in an existing codebase, when an agent must understand project origin, architecture, development stack, build and deployment pipeline, implemented features, dependencies, integrations, history, technical debt, security boundaries, and current verified state. Suitable for Mistral Vibe and multi-agent handoffs.
---

# Project Core Intelligence

## Mission

Understand the actual project before proposing or changing it. Build a source-backed understanding of its identity, origin, architecture, development environment, implementation history, operational systems, integrations, current condition, and constraints.

This is a reconnaissance and continuity skill, not implementation authorization. Its output should let another engineer enter the project without rediscovering its foundations or confusing planned features with working code.

The goal is not to claim knowledge of every file. Discover the full system, map the important parts, identify unknowns, and make evidence easy to verify.

## Operating principles

1. Inspect the actual repository, not only its README, issue descriptions, prior agent summaries, or marketing material.
2. Attach a file path, symbol, commit, workflow, test, runtime observation, or source link to important claims.
3. Revalidate time-sensitive facts against the checked-out branch and latest commit.
4. Distinguish shipped code, merged code, unmerged work, documentation, prototypes, disabled features, placeholders, and aspirations.
5. Trace user flows through UI, state, domain logic, services, persistence, platform APIs, deployment, and monitoring.
6. Identify stable contracts, existing product identity, data boundaries, platform behaviour, and known working flows before recommending changes.
7. Record inaccessible areas, missing submodules, unavailable secrets, untested platforms, and uncertain history explicitly.
8. Identify configuration names and where they are consumed; never print secret values or ask the user to paste them.
9. Reconnaissance is read-only by default. Do not deploy, publish, merge, delete, rotate credentials, alter production data, or change permissions.
10. Produce a concise project knowledge artifact that another agent can use and update with evidence.

## Required intake

Identify the exact repository, canonical URL, current branch, commit SHA, working-tree state, and whether the checkout is shallow or incomplete. Read applicable project instructions such as AGENTS.md, CLAUDE.md, CONTRIBUTING.md, root skills, architecture notes, and continuity documents. Identify the user's requested outcome, available tools, permissions, runtime access, and limits.

Do not ask the user to repeat information already present in repository evidence or valid handoff notes.

## Deep reconnaissance procedure

### A. Establish identity and origin

Investigate repository owner, canonical name, visibility, default branch, creation/update timestamps, license, topics, description, README history, prior project names, package names, application IDs, namespaces, branding, and legacy identifiers.

Review Git history: first commits, major milestones, branch and merge history, release tags, forks and upstream remotes when accessible. Inspect submodules, vendored code, copied templates, upstream projects, component licences, and attribution.

Establish the project's original purpose versus current product direction. Identify inherited, forked, rewritten, newly authored, or locally adapted components only where evidence supports the conclusion.

Never infer upstream provenance from a familiar directory or package name alone.

### B. Map repository structure

Build a meaningful directory map. Identify application entry points, feature/domain modules, UI and design-system layers, API/service clients, backend components, data models, repositories, databases and migrations, platform-specific implementations, build scripts, CI/CD workflows, deployment configuration, tests, fixtures, mocks, assets, generated files, binaries, large files, Git LFS, documentation, runbooks, and submodules.

Do not dump an unfiltered file tree. Group files by responsibility and identify key entry points and ownership boundaries.

### C. Determine the real development stack

Inspect manifests, lockfiles, toolchain files, build scripts and source code. Record exact observed versions where available:

- Languages and language versions.
- Frameworks and UI frameworks.
- Build systems and plugin versions.
- Package managers and lockfiles.
- Runtime targets and supported platforms.
- Database and persistence technologies.
- API protocols and authentication models.
- Media, graphics, networking and native libraries.
- Testing, linting, formatting, static analysis and security tools.
- Hosting, deployment, CDN, observability and telemetry.
- CI runner images, SDKs, emulators and build caches.

For each technology, record where it is declared and what it is used for. Do not call a transitive dependency a core runtime component merely because it appears in a lockfile.

### D. Reconstruct architecture and data flows

Produce a high-level system context diagram or Mermaid diagram, subsystem/module map, critical runtime and request/data flows, important interfaces and contracts, state ownership and persistence boundaries, platform-specific divergences, external integration boundaries, and security/trust boundaries.

Trace critical paths from user action to final effect. Identify where errors are classified, retried, cached, persisted, logged and surfaced.

For each major subsystem document responsibility, entry points, key files and symbols, inputs and outputs, dependencies, state and lifecycle, tests, failure modes, and known constraints.

### E. Inventory implemented product capabilities

Use these statuses:

- IMPLEMENTED + VERIFIED: code exists and suitable tests or runtime evidence confirm behaviour.
- IMPLEMENTED, NOT VERIFIED: code exists but adequate proof is unavailable.
- PARTIAL: some layers or flows exist; others are missing or incomplete.
- PROTOTYPE / EXPERIMENTAL: not a dependable product capability.
- DOCUMENTED / PLANNED: described but no implementation evidence found.
- DISABLED / FEATURE-FLAGGED: implementation exists but is not active by default.
- BROKEN / REGRESSED: evidence shows the capability fails.
- UNKNOWN: insufficient access or evidence.

For each feature capture user-facing outcome, relevant UI and backend/native implementation, main files and symbols, data/service dependencies, routes or entry points, test coverage, last known verification, and outstanding limitations.

Do not mark a feature verified merely because a component or test file exists.

### F. Understand build, test and release operations

Reconstruct prerequisites and toolchain setup, dependency resolution, local development commands, unit/integration/UI/end-to-end/device tests, debug and release build commands, artifact names and output paths, signing/release configuration (names only), CI triggers and job dependencies, caches and artifacts, deployment targets and promotion process, branch protections and required checks if readable, and rollback/recovery procedures if documented.

Run only safe checks that are available and appropriate. Never claim a command passed unless it was actually run and its result observed.

Differentiate source inspection, static checks, unit tests, browser/device/emulator tests, external integration tests, and production verification. A successful compile is not proof of correct runtime behaviour.

### G. Inspect history and implementation continuity

Review recent commits, merged and open pull requests, issues, release notes, CI runs, and architecture records.

Identify major features and when they entered the canonical branch, recent fixes and regressions, reverted or abandoned approaches, unresolved PRs and competing branches, test failures and last known causes, decisions that must not be undone, and existing work to extend rather than rebuild.

Independently verify agent-generated reports against code and test evidence. Preserve useful historical context but label stale findings.

### H. Map integrations and configuration

For each external integration record purpose, owning module, API/protocol, configuration variable names (not values), authentication mechanism and storage location, environment-specific behaviour, timeout/retry/rate-limit behaviour, failure/fallback behaviour, tests or mocks, and operational owner/access requirements.

Classify each integration as verified, configured but unverified, mocked, optional, disabled, unavailable, or planned.

Never expose tokens, keys, signing material, private endpoints, personal data, or sensitive production payloads.

### I. Audit quality, reliability and security

Inspect test coverage and gaps, static analysis, crash/error handling, observability, performance and memory-sensitive paths, concurrency and lifecycle handling, input validation, permissions and exported surfaces, secret handling and generated configuration, dependency/licence risks, CI workflow permissions and supply-chain controls, data retention and privacy.

Do not claim a formal security audit unless the appropriate tools and scope were actually used.

### J. Build a known-issues and risk register

For each issue record ID, description, severity and likelihood, affected subsystem, reproduction/evidence, current status, verified workaround, proposed next investigation, and whether it blocks release.

Separate confirmed defects from hypotheses and environment limitations.

## Evidence and confidence model

Use these labels consistently:

- VERIFIED FACT: directly supported by source, runtime output, test result, or repository metadata.
- OBSERVED: visible in code or configuration, but runtime behaviour not established.
- INFERENCE: reasoned interpretation; state supporting evidence.
- UNKNOWN: evidence unavailable or insufficient.
- STALE: previously true or reported, but not revalidated against current state.

Every major architectural or product claim must point to a repository path and symbol, workflow/job, commit or PR, test name/result, or external source URL.

Prefer primary sources: source code, manifests, workflows, tests, commit diffs and runtime evidence.

## Required deliverables

Create or update a project knowledge pack in the target repository, following existing documentation conventions. Prefer these paths unless equivalent documents already exist:

- docs/agent/PROJECT_INTELLIGENCE.md — canonical project brief and architecture.
- docs/agent/PROJECT_MAP.md — subsystem and important-file map.
- docs/agent/BUILD_AND_TEST_GUIDE.md — verified commands and CI path.
- docs/agent/FEATURE_INVENTORY.md — implemented capability status.
- docs/agent/KNOWN_ISSUES_AND_DECISIONS.md — defects, constraints and decisions.
- docs/agent/PROJECT_EVIDENCE_INDEX.md — source links, commits and verification evidence.

Do not create empty placeholders. A concise, complete set is better than many hollow files.

The knowledge pack must cover project identity and origin; current branch/commit and inspection date; product purpose and user journeys; stack with exact evidence; architecture and data-flow diagrams; repository map; feature inventory; build/test/release instructions; integrations and configuration; Git history and milestones; known issues, risks and technical debt; security/privacy/permission boundaries; product invariants; unverified areas and blockers; and recommended next steps.

## Project-specific first activation: CINEMAN / iPMAN TV

The following are initial reconnaissance leads, not immutable truths. Revalidate them against the exact branch and current source before relying on them.

### Verified starting identity

- Repository: remRADAR/cineman.
- Default branch: main.
- Repository description: “The real iPMan Network”.
- Root README identifies the product as iPMAN TV, a unified entertainment application for on-demand movies/series and Live TV.
- Gradle root project is named Nuvio.
- Android application ID observed in Android app build configuration: com.ipman.tv.
- Android namespace observed: com.nuvio.android.
- Root build uses Gradle Kotlin DSL and a version catalog at gradle/libs.versions.toml.
- settings.gradle.kts includes :composeApp and :provider-service; unless provider-service-only mode is selected it also includes :androidApp, :desktopSentry and :baselineprofile. On non-Windows hosts it includes the vendored :composeMediaPlayer project.
- Root README describes Kotlin, Compose Multiplatform, native Android/Android TV, HLS-compatible workflows, profile-scoped state and remote-friendly D-pad navigation.
- web/ is a separate Vite/React/TypeScript application with Vitest and Playwright scripts; its manifest includes React, hls.js, Vite, TypeScript, Vitest and Playwright.
- MPVKit and vendor/quickjs-kt are Git submodules; verify checkout and build status.
- Existing CI workflow files include Android validation, Android TV/restream validation, CinemaOS desktop release, Live TV native validation, native provider service, and web build. Inspect each current workflow in full.
- The web tree includes branding assets, bundled channel snapshot, HLS fixtures, CinemaOS and player components, playlist parsing, provider adapters, stream routing, playback recovery and related tests.
- Android app configuration includes com.ipman.tv and full/playstore distribution flavours; verify the current manifest, launcher, TV feature declarations and generated artifact names.

These differing product/package identifiers are migration/history clues. Do not casually rename them.

### Product invariants to investigate and preserve

- CINEMAN/iPMAN TV is a combined entertainment product, not two unrelated apps.
- Cinema and Live TV must remain reachable through the unified application experience.
- Preserve catalogue/provider behaviour, playback engines and lifecycle, playback position, audio/subtitle state, history and profile-scoped persistence.
- Preserve Android TV D-pad focus, remote back behaviour, mobile touch interaction and responsive scaling.
- Preserve approved iPMAN branding and visual assets. Do not substitute old CinemaOS/Nuvio identity or remove approved logo elements without explicit direction.
- Preserve provider rights boundaries. Do not bypass DRM, authentication, subscription, geography/licensing, rate limits or provider restrictions.
- Keep external routing/adaptation layers optional and safely degradable when services are unavailable.
- Verify actual production/deployment topology before claiming where web or native applications are hosted.

### Recent history leads to verify

Recent main history observed during initial setup included:
- A merge for Live TV playback recovery, provider adapters and regional routing (PR #14).
- A branding correction restoring horizontal side bars while removing unwanted diagonal logo lines.
- A web HLS playback correction preferring hls.js when Media Source Extensions are available, with native HLS fallback.
- An earlier production-readiness merge consolidating iPMAN TV integration, native providers, playback, Android TV and CI.

These are leads for source and regression inspection, not proof that every affected runtime path is correct.

### Historical limitations to recheck

A previous CI repair report stated that some web typecheck, Vitest, production build and Playwright checks passed on a historical commit; Android build and unit-test CI passed on that historical commit; two desktop regression tests remained unresolved; hosted-runner emulator startup was slow and KVM unavailable; and no Shield Agent / Freebuff integration existed in that reported environment.

Do not repeat those statuses as current. Re-run or inspect current workflow evidence.

## CINEMAN deep-map checklist

The first activation must map:

1. composeApp: shared product logic, UI, navigation, storage, providers, player abstractions and platform source sets.
2. androidApp: Android entry points, application ID, manifests, permissions, flavours, signing/build variants, TV/mobile behaviour and instrumentation tests.
3. provider-service: service API, deployment model, source/provider contracts, authentication, data flow and tests.
4. web/: React/Vite architecture, routes, Cinema/Live TV components, player, M3U ingestion, HLS, catalogue, state and browser tests.
5. native/: native engines, build scripts, downloaded/verified binaries, licensing and platform packaging.
6. vendor/, MPVKit and other submodules: upstream provenance, pinned revisions, licence obligations and build availability.
7. .github/workflows/: triggers, permissions, jobs, artifacts, emulator strategy, caches, secrets references and required checks.
8. docs/: product contracts, architecture decisions, CI history, release procedures and known gaps.
9. Asset and branding directories: canonical logos, icons, animations, backgrounds, fonts, posters and references.
10. Deployment configuration and service manifests: actual environments, URLs, health checks, secret names, release process and rollback.

Map each user journey across relevant layers, rather than documenting each folder in isolation.

## Handoff protocol for implementation agents

After reconnaissance, produce an Agent Entry Brief containing what the product is; how it is built; where the relevant feature lives; which contracts must be preserved; what is already implemented; what is genuinely missing; which tests prove current behaviour; what is not verified; and the smallest safe implementation path.

Before substantial implementation:
1. Read the knowledge pack.
2. Confirm its inspected commit still matches the working branch or update it.
3. Read relevant source and tests.
4. Reproduce the target issue where possible.
5. State acceptance criteria and preservation boundaries.
6. Make a narrow change.
7. Run relevant checks.
8. Review the diff for regressions and unrelated changes.
9. Update the knowledge pack only when durable facts or decisions changed.

For CINEMAN SHIELD, do not begin building the guardian until the actual asset inventory, route graph, build matrix, player boundaries and existing CI checks have been mapped. Shield must protect the real architecture, not a guessed architecture.

## Completion standard

Reconnaissance is complete only when project identity and origin are evidence-backed; stack and toolchain are mapped; major subsystems and critical data flows are understood; implemented features are distinguished from plans and prototypes; build/test/release paths are documented with real commands and evidence; recent history and unresolved work are recorded; product invariants and security boundaries are explicit; unknowns and blockers are visible; and another agent can identify the correct files, tests and contracts before making a change.

Finish with what was inspected, what is verified, what remains unknown and the exact commit the knowledge pack describes.
