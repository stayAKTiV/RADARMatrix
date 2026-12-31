# RADARMatrix — Development Roadmap

> Roadmap baseline: 31 December 2026  
> Product owner: RADARCharts by REM  
> Guiding rule: reconcile and verify the existing system before adding another disconnected subsystem.

## North star

Deliver a private, founder-controlled intelligence operating environment that understands REM, preserves institutional knowledge, coordinates specialist capabilities, connects authorized services and executes delegated work with evidence and approval.

## Priority model

- **P0 — Foundation blocker:** must be resolved before calling the core platform dependable.
- **P1 — Core capability:** materially advances the operating environment after P0 boundaries are sound.
- **P2 — Expansion:** additional product capabilities after the core is integrated.
- **Separate programme:** related engineering work with its own acceptance criteria and release lifecycle.

## Stage 0 — Documentation and source-of-truth reconciliation

**Priority:** P0  
**Status:** Documentation package prepared on a dedicated branch; PR review required.

Deliverables:
- Authoritative root README.
- Comprehensive project guide.
- Evidence-based feature inventory.
- Consolidated system architecture.
- This roadmap.
- Standalone project source-information document.

Acceptance:
- Every major subsystem has an owner and source path.
- Implemented, partial, planned, disabled and unverified capabilities are clearly distinguished.
- Historical docs are linked without being treated as current production evidence.
- README, package metadata, current branch and deployment facts are not conflated.
- Project source document can be used as a standalone context file by future agents.

## Stage 1 — Production identity and security closure

**Priority:** P0

Work:
1. Verify founder login and TOTP behavior against the deployed service.
2. Verify Cloudflare Access trust and proxy boundaries.
3. Verify API/MCP credentials, scopes, expiry, revocation and recovery.
4. Confirm no public registration, anonymous private-memory access or public agent discovery.
5. Confirm one consistent principal/workspace authorization model across console, API, MCP, IDE, execution host and future channels.
6. Confirm secret values are held only in server-side secret stores.
7. Add branch protection and required CI checks after the owner approves the policy.
8. Review open security/authentication PRs and reconcile them into one accepted implementation.

Acceptance:
- Positive and negative authentication tests pass.
- Unauthenticated and unauthorized paths fail closed.
- Revocation is verified.
- Cross-workspace access is rejected.
- Consequential actions cannot bypass founder approval.
- Production configuration is documented without exposing secret values.

## Stage 2 — Canonical persistence and memory

**Priority:** P0

Work:
1. Inventory every file-backed store, D1 schema, Supabase adapter and R2 path.
2. Decide canonical owners for identity, membership, tasks, approvals, memory, audit, integration metadata and workspace data.
3. Resolve the retired Supabase project and replacement decision.
4. Choose the supported durable execution store and deployment topology.
5. Define migrations, backup, export, restore, retention and recovery.
6. Verify memory survives process restart and is scoped to the correct founder/workspace/project.
7. Ensure no provider credential or sensitive payload is stored in ordinary project memory.

Acceptance:
- A documented data ownership matrix exists.
- A fresh deployment can initialize or migrate data deterministically.
- Restart and restore tests preserve required records.
- Audit/approval state cannot be silently rewritten.
- Cross-project access controls are tested.

## Stage 3 — Master Intelligence and governed execution

**Priority:** P0

Work:
1. Reconcile the agent profile registry, workforce map, skills and queue manifest.
2. Preserve plan-only behavior for ungranted agents.
3. Define a separate execution manifest with explicit tool capability declarations and project scope.
4. Verify Master Intelligence request intake, project binding and context retrieval.
5. Verify model routing with real configured providers and deterministic unavailable states.
6. Verify queue leases, worker lifecycle, retry, timeout, cancellation and dead-letter handling.
7. Verify model receipts and durable task history.
8. Complete approval, rejection and resume behavior.
9. Connect the Matrix API and MCP paths to the same governed execution services only through trusted composition roots.
10. Establish cost/usage budgets and an emergency stop.

Acceptance:
- A test request resolves a real project and relevant context.
- Specialist selection is deterministic and bounded.
- A configured model invocation either returns a real response or an explicit provider failure.
- Authorized low-risk work executes through the intended worker.
- Consequential work pauses for approval and cannot self-approve.
- Restart/retry does not duplicate consequential operations.
- Final status is backed by execution and verification evidence.

## Stage 4 — MCP and integration gateway

**Priority:** P0/P1

Work:
1. Verify the production MCP endpoint at `matrix.remradar.com/mcp`.
2. Verify OAuth discovery, PKCE, registered client, scopes, consent and revocation with a real external client.
3. Confirm the deployed runtime commit and service configuration.
4. Complete Composio founder-only account lifecycle and tool-scope controls.
5. Verify GitHub, Cloudflare and Gmail independently.
6. Add provider adapters one at a time based on actual REM use and available authorization.
7. Keep analytics, read and write permissions separate.
8. Enforce Instagram Story-only publishing and other channel-specific policy at the server boundary.
9. Establish provider health, webhook verification, idempotency, retry and audit records.

Acceptance:
- Each integration has a truthful lifecycle state.
- Live health checks prove the specific authorized account connection.
- Revocation and permission changes are enforced.
- ChatGPT connector credentials are not assumed to be Matrix server credentials.
- All external mutations pass the relevant approval and audit gates.

## Stage 5 — Matrix IDE and persistent workstation

**Priority:** P1

Work:
1. Verify the authenticated Matrix API workspace from the console.
2. Verify registered project roots and path confinement.
3. Verify safe file read/write and read-only Git operations.
4. Complete remote execution-host provisioning and authentication only after a private deployment boundary is established.
5. Verify command allowlists, session confinement, timeouts, output limits and audit logs.
6. Ensure the IDE displays local fallback versus server workspace versus remote execution truthfully.
7. Connect project Git operations through scoped credentials and approval policy.
8. Verify persistence across process and container restarts.

Acceptance:
- An authorized operator edits a real registered repository file.
- The resulting diff is visible from the same repository.
- A real allowed command executes only in the registered project root.
- An unauthorized path or command is rejected.
- No browser bundle contains execution-host credentials.

## Stage 6 — Halo OS and cloud desktop

**Priority:** P1

Work:
1. Keep Halo OS shell/navigation separate from the Linux host.
2. Provision a persistent VM if the GUI desktop is approved.
3. Deploy code-server and XFCE GUI containers with private access only.
4. Verify TOTP/authenticated reverse proxy before convenient browser access.
5. Verify shared workspace volume, persistent home and settings.
6. Test encrypted backup and restore to a clean volume.
7. Add real health reporting, resource limits and recovery controls.
8. Verify ARM64 compatibility on actual ARM64 infrastructure.

Acceptance:
- Founder can access the private desktop from a supported mobile/desktop browser.
- Workspace and settings survive restart.
- GUI and IDE share the intended workspace.
- Unauthenticated external access is blocked.
- Backup restore is demonstrated.
- The deployment is not represented as a full VM if it is a container on a host VM.

## Stage 7 — Product workload integrations

**Priority:** P2

Potential work:
- RADARSite content and release metadata ingestion.
- RADARMe artist workspace integration.
- RADARKit service/workflow coordination.
- Cineman project intelligence.
- dUMb production workflow integration.
- RADAR Sonic Engine specialist workflows.
- Shorts and media production operations.
- Marketing and editorial intelligence.

Rules:
- Each project retains its own source of truth.
- Use documented APIs/webhooks or scoped repository operations.
- Do not copy credentials or duplicate canonical business records.
- Rights, platform policies and publishing approval remain explicit.
- Integrate one project workflow at a time with a verifiable end-to-end acceptance case.

## Separate programme — RADAR OS

RADAR OS remains a separate engineering programme under `os/radar-os/`.

Current repository documentation describes a Stage 0.1 development/validation scaffold, not a bootable release.

Next gates:
1. Review current Stage 0.1 evidence and unresolved PRs.
2. Verify deterministic AMD64 and ARM64 build inputs.
3. Produce an actual image in an approved environment.
4. Validate image metadata, checksums, architecture and boot evidence.
5. Verify QEMU boot on each supported architecture.
6. Establish reproducibility and supply-chain provenance.
7. Define signing, update, recovery and device installation policy.
8. Do not call it production-ready until real boot/device acceptance passes.

## Release gates

A RADARMatrix release should not be called production-ready until:
- Core CI and type checks pass on the release commit.
- Security and authority-boundary tests pass.
- Production auth and workspace isolation are verified.
- Canonical persistence, backup and restore are verified.
- MCP endpoint and provider connections are live-tested where claimed.
- Worker/execution lifecycle is verified with real configured providers.
- Mobile and desktop operator workflows are tested.
- Deployment rollback and emergency stop are documented.
- Documentation and feature inventory match the release commit.

## Immediate next actions

1. Review and merge this documentation PR only after checking all links and status claims.
2. Reconcile the latest PR #84 CI failures without weakening tests.
3. Audit the current main-branch production deployment against the repository commit.
4. Close the persistence source-of-truth decision.
5. Verify founder authentication and external MCP end-to-end.
6. Select one narrow execution path and prove it end-to-end before broadening the agent workforce.
