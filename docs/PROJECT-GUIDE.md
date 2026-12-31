# RADARMatrix — Project Guide

> **Product:** RADARMatrix  
> **Owner:** RADARCharts by REM / Royal Empire Management  
> **Primary deployment target:** `https://matrix.remradar.com`  
> **Repository:** [stayAKTiV/RADARMatrix](https://github.com/stayAKTiV/RADARMatrix)  
> **Documentation baseline:** `main` at `747cc2381d368147821007be6d06ef2c5c393ace` (31 December 2026)

## 1. What RADARMatrix is

RADARMatrix is the founder-controlled intelligence, orchestration and operating environment being built for Royal Empire Management (REM) and RADARCharts by REM.

It is intended to give REM one persistent system for understanding its business, retaining institutional and project knowledge, coordinating specialist agents, connecting authorized tools and services, managing development work, and carrying out delegated operations with traceable approval and verification.

RADARMatrix is not simply a chatbot, a prompt collection, an MCP endpoint, or a conventional admin dashboard. It is a multi-layer system whose user interface, intelligence runtime, agent workforce, memory, integration gateway, execution services and governance controls are intended to operate as one product.

**Product promise:** one intelligence environment that can understand the REM ecosystem, preserve its knowledge, coordinate specialist capabilities and turn authorized instructions into verifiable outcomes.

This promise describes the product direction. It does not mean every planned integration or operating-system feature is already deployed or production-verified.

## 2. Why it exists

REM operates multiple related brands, products, repositories, services and creative workflows. Without a shared intelligence layer, knowledge and operating context become fragmented across chats, files, repositories, cloud services and individual agents.

RADARMatrix is intended to reduce that fragmentation by providing:

- A canonical project and agent registry.
- Persistent, governed memory and source retrieval.
- Reusable specialist skills and workflow instructions.
- Capability-aware model and provider selection.
- A task and execution lifecycle with approval boundaries.
- A controlled gateway to external services.
- A unified console and development workspace.
- Operational visibility, audit history and recovery mechanisms.

The product should preserve founder intent and project continuity rather than repeatedly reconstructing the business from disconnected prompts.

## 3. Position in the REM ecosystem

RADARMatrix is the intelligence and orchestration layer. It should coordinate existing REM products, not absorb or duplicate their ownership.

| Project | Role in the ecosystem | Matrix relationship |
|---|---|---|
| RADARSite | Public RADARCharts website, editorial content and publishing primitives | Project knowledge, repository operations and approved service integration |
| RADARMe | Artist Success Operating System and artist-facing workspace | Artist/project coordination and approved integration |
| RADARKit | Artist toolkit and service surface | Capability and workflow coordination |
| reCODE | Development/workstation environment | Matrix intelligence and authorized project context |
| Cineman | Entertainment product | Separate product; integrate only through explicit project contracts |
| dUMb | Podcast production operating system | Production workflow coordination when its APIs and capabilities are verified |
| Halo OS | Desktop-style operating environment and shell | Matrix operating surface; not synonymous with a full Linux host |
| RADAR OS | Proposed bootable Linux foundation beneath Halo OS | Separate OS engineering workstream |
| RADAR Vibe Queue | Portable skills and workflow prompt library | Upstream knowledge source for Matrix's vendored skill corpus |

Each connected repository and deployed service remains its own source of truth. Matrix should coordinate them through documented interfaces, scoped access and explicit ownership.

## 4. Product principles and non-goals

### Principles

1. **Founder authority:** the default instance is private and founder-controlled.
2. **Truthful state:** discovery, implementation, configuration, authorization, availability and successful execution are different states.
3. **Prepare is not execute:** a plan, draft, task record or approval request is not proof that an external action occurred.
4. **Least privilege:** agents and integrations receive only the permissions needed for a defined task.
5. **Traceability:** important tasks, decisions, model calls and external actions should have evidence and audit records.
6. **Provider portability:** model and service providers should sit behind explicit adapters where practical.
7. **Project ownership:** existing REM products retain their own data and release authority.
8. **Data portability:** knowledge, tasks, files and configuration should be exportable and recoverable.
9. **Cost discipline:** prefer open-source and free/low-cost infrastructure; no paid subscription or service should be assumed approved.
10. **Mobile-first control:** founder operations should remain usable from a phone, with a cloud workstation for heavier development tasks.

### Non-goals

RADARMatrix is not intended to become:

- A public chatbot or public SaaS registration platform.
- A public agent marketplace.
- An anonymous MCP endpoint.
- An unrestricted autonomous actor with founder-level authority.
- A replacement for every REM product's own repository or database.
- A claim that every provider in a catalogue is connected.
- A pretend desktop where simulated commands are presented as real execution.

## 5. Main product surfaces

### 5.1 Matrix Console

Location: `apps/matrix-console/`

The console is the primary operator interface. It includes the neural-core shell, authentication gate, module panels and routes for the major Matrix work areas.

Documented module surfaces include:

- Overview and system status.
- RADAR Chat.
- Agent Network.
- Skills Library.
- Knowledge Centre.
- Task Centre.
- Connections.
- Matrix IDE.
- Operator Screen.
- Cloud Computer.
- Halo OS.
- Additional operational and creative modules as they are integrated.

The neural interface uses a Canvas 2D renderer migrated from RADARSite. The brain's visual nodes are mapped to Matrix modules through a node registry. The renderer is a navigation and interaction surface; a visual node is not proof that its target capability is available or connected.

### 5.2 Matrix API

Location: `apps/matrix-api/`

The Matrix API is the HTTP service consumed by the console. Its current source integrates founder authentication, Cloudflare Access authentication, workspace routes, model invocation, memory, agent metadata, integration status, Composio bridge routes, MCP transport/OAuth handlers, approvals and Shorts-related routes.

The server source explicitly states that its default service behavior is read and model-inference oriented, with mutations paused. The exact active deployment configuration must be checked separately.

### 5.3 MCP Server and Gateway

Location: `apps/mcp-server/`

The MCP subsystem exposes a structured tool contract to external AI clients. It includes request handling, tool schemas, authentication, OAuth, authorization, workspace scoping and runtime modules.

The MCP transport and OAuth authorization-code + PKCE flow are documented as implemented and tested on loopback HTTP. That is not the same as proving a live, externally reachable production service at `https://matrix.remradar.com/mcp`.

### 5.4 Master Intelligence and agent runtime

Location: `apps/mcp-server/src/runtime/`

Master Intelligence is the central orchestration layer. It classifies requests, identifies relevant domains and projects, selects specialist routes, resolves approved knowledge and model capabilities, and creates tracked work.

The repository also contains a separate execution engine, task queue, worker runtime, model receipts and execution history.

Do not collapse these into one status:
- The agent registry and routing planner are deliberately `plan_only`, with no MCP tool grants.
- Master Intelligence and worker/execution modules exist as separate runtime components.
- The D1 durable transaction Worker remains a separate local-only/unintegrated path with execution disabled by default.
- Production end-to-end multi-agent execution must be proven through the actual deployed composition and provider authorization.

### 5.5 Agent skills and RADAR Vibe Queue

Location: `apps/agent-skills/`

Matrix vendors a versioned specialist knowledge corpus derived from RADAR Vibe Queue and maintains Matrix-specific agent profiles separately.

The library contains:
- Specialist skill instructions.
- Workflow prompts.
- Knowledge cues and references.
- Agent profiles and registries.
- An integrity manifest with byte lengths and SHA-256 hashes.

The skill library is guidance, not executable authority. Current routing validation requires profiles to remain `plan_only` with empty `allowedMcpTools` arrays. Loading a skill does not grant credentials, connector access, repository write permission or deployment authority.

### 5.6 Memory and knowledge

Relevant runtime modules include:
- `memory-store.cjs`
- `memory-store-durable.cjs`
- `repo-knowledge.cjs`
- `local-rag.cjs`
- `source-fetcher.cjs`
- `supabase-store.mjs`

The intended memory domains include founder context, institutional knowledge, project context, technical decisions, agent knowledge, task history and research sources.

The existence of local durable stores and a Supabase adapter does not prove that one production database is configured as the canonical source of truth. The deployment guide records the earlier Supabase project as deleted and the replacement as pending. Production persistence ownership remains a reconciliation item.

### 5.7 Model catalogue and provider routing

Location: `packages/llm-catalog/` and `apps/mcp-server/src/runtime/`

The model catalogue and router organize provider/model capabilities and route profiles. The runtime includes provider adapters, a secure model gateway and invocation receipts.

A model appearing in the catalogue is not proof of working credentials, quota, provider eligibility, latency, uptime or cost. Provider health must be established through an actual authorized invocation.

### 5.8 Integration gateway

The integration catalogue and gateway represent provider lifecycle and health. The documented lifecycle distinguishes discovery, adapter implementation, authentication, authorization, connection testing and availability.

Examples of intended integrations include GitHub, Cloudflare, Gmail, Windsor.ai, Instagram, messaging providers, Spotify and Google services. These are not all verified Matrix-server connections.

ChatGPT's own connected apps do not automatically transfer their tokens or permissions to the Matrix Render service. Matrix requires its own supported provider authorization or a separately documented integration route.

### 5.9 Matrix IDE and execution host

The Matrix IDE is in `apps/matrix-console/src/ide/`. It includes a CodeMirror editor, explorer, tabs, virtual fallback workspace, remote workspace client and terminal interface.

There are two distinct server-side paths:
- The Matrix API workspace service exposes explicitly registered project roots, confined file operations, read-only Git status/log/diff and an allowlist of read-only terminal commands.
- The optional execution host can provide real shell sessions and broader allowlisted commands when its URL and server-held token are configured. It confines operations to registered roots, uses bounded sessions and writes an audit log.

The IDE uses the authenticated server workspace when available and clearly labelled browser-local fallback otherwise. Remote execution is not implied merely by the editor being visible.

### 5.10 Halo OS and cloud desktop

Halo OS is the desktop-style operating shell in the Matrix Console. It is a UI/workspace initiative, not itself a Linux distribution or provisioned cloud VM.

Cloud desktop infrastructure is under `infra/cloud-desktop/`:
- The standard code-server deployment provides a persistent browser IDE.
- The GUI variant uses an XFCE desktop container on a separately provisioned persistent cloud VM.
- Both require host infrastructure, private access and appropriate gateway protection.
- Repository documentation explicitly says Render's static web service is not a Linux VM.

### 5.11 RADAR OS

Location: `os/radar-os/`

RADAR OS is the proposed bootable Linux foundation beneath Halo OS. The current README describes a Stage 0.1 development/validation scaffold, not a bootable release. It contains Debian Live configuration, AMD64/ARM64 manifests, QEMU documentation, build and image-validation scripts, tests and evidence artifacts.

A completed production OS, signed update channel, physical-device installer and release-ready image must not be claimed without the corresponding build, boot, repeatability, signing and device acceptance evidence.

### 5.12 Additional workloads

The repository also contains:
- `apps/brand-studio/`: brand asset/command-centre application.
- `apps/browser-extension/`: browser integration.
- `apps/naruto-fight-archive/`: archive/catalogue and Shorts production workload.
- `infra/ollama/`: local inference Compose setup.
- `supabase/`: database migrations.
- Cloudflare infrastructure and Worker configurations.

These workloads must remain clearly separated from the core Matrix intelligence and authority contracts.

## 6. Technology and development stack

Observed from the root manifest, app sources and repository tree:

| Area | Technology / implementation |
|---|---|
| Runtime | Node.js, minimum declared version `>=22.18` |
| Languages | JavaScript, TypeScript, TSX, SQL, shell |
| Frontend | React, Vite, TypeScript |
| Editor | CodeMirror 6 |
| Protocol | Model Context Protocol SDK |
| Backend | Node HTTP services and modular runtime components |
| AI | Model catalogue, provider adapters, model router, local Ollama path |
| Persistence | Local file-backed stores, Cloudflare D1 schemas/runtimes, Supabase adapter/migrations |
| Infrastructure | Cloudflare Workers, Docker Compose, code-server, optional XFCE Webtop, OCI/ARM64 work |
| Tests | Node test runner, shell tests, TypeScript checks, app build/smoke tests |
| CI | GitHub Actions |

Root package metadata currently reports version `0.9.0`, while the package description and the old README still use earlier “brand asset command center / integration foundation” language. Documentation has been refreshed to describe the actual wider repository without changing runtime version metadata.

## 7. Security and founder authority

The required private-instance policy is documented in `docs/RADARMATRIX-PRIVATE-FOUNDER-INSTANCE.md`.

Key requirements:
- One founder-controlled principal by default.
- No public self-registration or anonymous access to private memory, projects, agents or tools.
- Interactive authentication and separate revocable API/MCP credentials.
- Server-side secret storage; never expose credentials in browser bundles, prompts, logs or repository files.
- Workspace/project confinement and least privilege.
- Webhook authenticity and verified messaging-sender pairing.
- Auditability, revocation, backups and recovery.
- Explicit founder approval for public publishing, outbound communications, paid spend, deletion, permission changes, repository merges and production deployment.

CZA OF REM is the executive intelligence twin, not the human founder, legal signatory, account owner or independent corporate representative. It does not inherit unrestricted founder authority.

## 8. How a request should flow

The target operating lifecycle is:

1. **Intake:** receive the instruction through an authenticated Matrix surface.
2. **Context:** identify the project, relevant history, constraints and source documents.
3. **Classification:** determine the domain, desired outcome and risk class.
4. **Routing:** select suitable specialist profiles and skills.
5. **Model selection:** select an available provider/model based on capability and policy.
6. **Planning:** create a bounded plan and explicit output contract.
7. **Authorization:** verify the principal, workspace, tool grant and any required approval.
8. **Execution:** run only the approved task through the correct worker/adapter.
9. **Verification:** test the result and capture source evidence, receipts and errors.
10. **Memory:** record durable project knowledge or a formal decision where appropriate.
11. **Reporting:** distinguish completed, partial, blocked and unverified work.

A planned route is not an executed task. A queued task is not a completed task. A provider catalogue entry is not an authenticated integration. A successful local test is not production acceptance.

## 9. Repository map

| Path | Responsibility |
|---|---|
| `apps/matrix-console/` | Main operator console and Halo/IDE UI |
| `apps/matrix-api/` | HTTP API and console service composition |
| `apps/mcp-server/` | MCP gateway, auth, runtime, orchestration and execution modules |
| `apps/agent-skills/` | Agent profiles, skills, queues, knowledge index and manifest |
| `apps/execution-host/` | Optional remote execution service |
| `apps/brand-studio/` | Brand command-centre application |
| `apps/browser-extension/` | Browser integration |
| `apps/naruto-fight-archive/` | Archive and Shorts workload |
| `packages/contracts/` | Shared contracts |
| `packages/llm-catalog/` | Model catalogue |
| `infra/cloud-desktop/` | Code-server and GUI desktop deployment assets |
| `infra/cloud-server/` | Cloud server Compose stack |
| `infra/cloudflare/` | Cloudflare deployment/configuration |
| `infra/oci-arm64/` | OCI/ARM64 infrastructure work |
| `infra/ollama/` | Local model runtime |
| `os/radar-os/` | RADAR OS scaffold and validation |
| `supabase/` | SQL migrations |
| `tests/` | Runtime, security, integration, OS and UI tests |
| `scripts/` | Build, validation, maintenance and operational scripts |
| `docs/` | Architecture, policies, runbooks and implementation records |
| `.github/workflows/` | CI, health, security and deployment workflows |

## 10. Build, test and operate

### Prerequisites

- Node.js 22.18 or newer.
- npm compatible with the committed lockfile.
- Docker/Compose only for container-based local services.
- Wrangler only for local Cloudflare Worker/D1 workflows.
- Additional toolchains only for the relevant OS, cloud or media workload.

### Core commands

```bash
npm ci
npm test
npm run typecheck
npm run build:matrix-console
npm run typecheck:matrix-console
npm run test:matrix-console
npm run verify-agent
npm run freshness:skills
npm run check:authority-boundary
npm run test:deployment
```

Additional targeted suites are declared in `package.json`, including:
- `npm run test:gateway`
- `npm run test:contract`
- `npm run test:agents`
- `npm run test:workforce`
- `npm run test:continuous-ops`
- `npm run test:d1-local`
- `npm run test:durable-gateway`
- `npm run test:webhook-security`
- `npm run test:event-pipeline`
- `npm run test:local-ollama`

Run the relevant command and inspect its exit status before reporting a result. Some integration workflows require local services or environment configuration and should not be represented as live production tests.

## 11. Current known boundaries

At the documentation baseline:
- MCP transport and OAuth flow are locally implemented/tested; live production MCP at the target domain is not verified.
- Agent profiles and the deterministic route planner remain plan-only with no MCP tool grants.
- A separate Master Intelligence execution engine and worker modules exist; production end-to-end workforce execution must be independently accepted.
- The D1 durable transaction Worker is local-only/unintegrated and disabled by default.
- The old Supabase project is documented as deleted; replacement production persistence is pending.
- Matrix IDE can use an authenticated server workspace; it falls back locally when unavailable. Real shell execution requires the separately configured execution host.
- Cloud desktop assets exist, but host provisioning and protected public access are separate deployment requirements.
- RADAR OS remains a development/validation scaffold, not a bootable release.
- Provider catalogues and adapter code do not prove account authorization or live service health.

See [Feature Inventory](FEATURE-INVENTORY.md) for a more granular status register and [Roadmap](ROADMAP.md) for the recommended completion sequence.

## 12. Source of truth and update discipline

Use the following hierarchy:
1. Current source code, manifests, migrations and configuration.
2. Current tests and workflow results.
3. Current deployment/provider observations.
4. Current architecture and operational documents.
5. Historical implementation reports and PR descriptions.
6. Prior assistant summaries and product aspirations.

When sources conflict, preserve the conflict as an explicit finding until it is reconciled. Update the project source-information file when major architecture, status or deployment facts change.

## 13. Primary references

- [Root README](../README.md)
- [Core Architecture](CORE-ARCHITECTURE.md)
- [Agent Routing](AGENT-ROUTING.md)
- [Durable Transaction Runtime](DURABLE-TRANSACTION-RUNTIME.md)
- [Private Founder Instance Policy](RADARMATRIX-PRIVATE-FOUNDER-INSTANCE.md)
- [MCP and OAuth](MCP-OAUTH.md)
- [Neural Core Console](NEURAL-CORE-CONSOLE.md)
- [Matrix IDE](MATRIX-IDE.md)
- [Deployment Readiness](DEPLOYMENT.md)
- [Connector and Distribution Architecture](RADARMATRIX-DISTRIBUTION-AND-CONNECTOR-ARCHITECTURE.md)
- [Operating Environment Completion Programme](RADARMATRIX-OPERATING-ENVIRONMENT-COMPLETION.md)
- [Project Source Information](PROJECT-SOURCE-INFORMATION.md)
- [Feature Inventory](FEATURE-INVENTORY.md)
- [System Architecture](SYSTEM-ARCHITECTURE.md)
- [Roadmap](ROADMAP.md)
