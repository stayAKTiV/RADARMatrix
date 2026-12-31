# RADARMatrix

**RADARMatrix is the founder-controlled intelligence, orchestration, memory and execution environment for RADARCharts by REM / Royal Empire Management.**

It is being built to give REM one persistent system for understanding its business and projects, preserving institutional knowledge, coordinating specialist agents, connecting authorized services, managing development work and executing delegated operations with traceable approvals and verifiable outcomes.

> **One intelligence. Multiple specialist capabilities. Shared institutional knowledge. Controlled execution. Verifiable outcomes.**

**Primary target:** [matrix.remradar.com](https://matrix.remradar.com)  
**Repository:** [stayAKTiV/RADARMatrix](https://github.com/stayAKTiV/RADARMatrix)  
**Package:** `radarmatrix@0.9.0` · **Node.js:** `>=22.18` · **License:** MIT

---

## What RADARMatrix is

RADARMatrix is not just a chatbot, an MCP endpoint or a dashboard. It is a multi-layer operating environment combining:

- **Matrix Console:** the operator interface and neural navigation system.
- **Matrix API:** the authenticated HTTP service behind the console.
- **MCP Gateway:** structured access for external AI clients.
- **Master Intelligence:** request understanding, project context and orchestration.
- **Agent Network:** specialist profiles, skills, workflow prompts and routing.
- **Model Intelligence:** provider catalogue, capability-aware model routing and invocation.
- **Memory and Knowledge:** institutional context, project records, retrieval and source grounding.
- **Integration Gateway:** lifecycle, authorization and health management for external services.
- **Execution Runtime:** tasks, queues, workers, approvals, receipts and history.
- **Matrix IDE / Execution Host:** project workspace and optional isolated remote command execution.
- **Halo OS / Cloud Desktop:** desktop-style operator shell and optional persistent workstation.
- **RADAR OS:** a separate Linux foundation engineering programme.

The goal is to make these capabilities work as one governed system while keeping each REM product and repository as its own source of truth.

## Where it sits in the REM ecosystem

| Project | Responsibility |
|---|---|
| RADARSite | Public website, editorial content, release metadata and publishing primitives |
| RADARMe | Artist Success Operating System and artist workspace |
| RADARKit | Artist tools and service surface |
| reCODE | Development workstation environment |
| Cineman | Entertainment product |
| dUMb | Podcast production operating system |
| Halo OS | Desktop-style operating shell |
| RADAR OS | Proposed bootable Linux foundation beneath Halo OS |
| RADAR Vibe Queue | Portable specialist skills and workflow prompt library |
| **RADARMatrix** | **Central intelligence, orchestration and governed execution layer** |

Matrix coordinates these projects; it does not replace their canonical data, release ownership or access controls.

## Current implementation boundaries

The repository contains substantial working foundations, but not every subsystem is production-ready. The following distinctions are important:

| Area | Current evidence-based state |
|---|---|
| Matrix Console | Implemented; build, typecheck and smoke-test commands exist |
| Neural Console | Implemented; Canvas 2D renderer and node/module registry |
| Matrix API | Implemented; live deployment state must be checked separately |
| MCP transport | Implemented and tested on loopback; production endpoint not verified here |
| OAuth authorization flow | Implemented and tested locally; live external-client flow not verified here |
| Agent skill corpus | Vendored and integrity-indexed; skills are guidance, not permissions |
| Specialist router | Implemented, deliberately plan-only, with no MCP tool grants |
| Master Intelligence | Orchestration components implemented |
| Execution engine / workers | Separate runtime components and tests exist; production end-to-end execution needs acceptance |
| D1 durable transaction runtime | Local implementation; not integrated into production and disabled by default |
| Memory / RAG | Local and durable adapters exist; canonical production persistence remains unresolved |
| Model routing | Catalogue and provider adapters exist; provider health depends on real credentials and account access |
| Integrations | Gateway and lifecycle foundation exist; each account authorization must be verified separately |
| Matrix IDE | Editor supports authenticated server workspace and browser-local fallback |
| Remote execution host | Implemented; requires separately configured, protected host and server-held token |
| Cloud desktop | Code-server and optional XFCE deployment assets exist; persistent VM provisioning is required |
| Halo OS | Desktop shell/navigation, not a complete operating system |
| RADAR OS | Stage 0.1 development/validation scaffold; not a bootable release |

**Important:** a catalogue entry is not a connected account; a task plan is not execution; a passing local test is not production acceptance; a public URL is not proof that the service is healthy or private.

See [Feature Inventory](docs/FEATURE-INVENTORY.md) for detailed status and evidence.

## Architecture at a glance

```mermaid
flowchart TB
  F[Founder / Operator]
  C[Matrix Console / Halo / IDE]
  A[Matrix API]
  M[MCP Gateway]
  I[Identity + Authorization]
  MI[Master Intelligence]
  K[Memory + Project Knowledge]
  R[Agent Router + Skill Library]
  L[Model Router + Providers]
  Q[Task Queue + Execution Engine]
  W[Workers + Receipts]
  G[Integration Gateway]
  P[Authorized External Providers]
  F --> C --> A
  F --> M
  A --> I
  M --> I
  I --> MI
  MI --> K
  MI --> R
  MI --> L
  MI --> Q --> W
  A --> G
  W --> G --> P
```

This is the logical architecture, not a claim that every connection is active in production. The separate D1 transaction Worker, cloud desktop, remote execution host and external provider adapters have additional configuration and acceptance gates.

## Security and founder authority

RADARMatrix is intended to be a private, founder-operated instance. Public registration, anonymous access to private memory, public agent discovery and unscoped API access are not part of the product.

Core invariants:

- One founder-controlled principal by default.
- Consistent identity and authorization across console, API, MCP, IDE and future messaging.
- Server-side secret storage; never expose credentials in source, prompts, browser bundles or logs.
- Least privilege for projects, agents, models and integrations.
- Skills and agent profiles do not grant tool access.
- Explicit founder approval for public publishing, external communications, paid spend, deletion, permission changes, repository merges and production deployment.
- Audit records, revocation, backup and recovery.

CZA OF REM is the executive intelligence twin, not the human founder or an unrestricted authority.

See [Private Founder Instance Policy](docs/RADARMATRIX-PRIVATE-FOUNDER-INSTANCE.md).

## Repository map

| Path | Purpose |
|---|---|
| `apps/matrix-console/` | Main operator console, neural interface, IDE and Halo shell |
| `apps/matrix-api/` | HTTP API, authentication, workspace and service composition |
| `apps/mcp-server/` | MCP transport/gateway, auth, memory, agents and runtime |
| `apps/agent-skills/` | Agent profiles, skills, queues, knowledge and integrity manifest |
| `apps/execution-host/` | Optional isolated remote execution service |
| `apps/brand-studio/` | Brand command-centre workload |
| `apps/browser-extension/` | Browser integration |
| `apps/naruto-fight-archive/` | Archive and Shorts workload |
| `packages/contracts/` | Shared contracts |
| `packages/llm-catalog/` | Model/provider catalogue |
| `infra/` | Cloud desktop, server, Cloudflare, OCI/ARM64 and Ollama assets |
| `os/radar-os/` | RADAR OS development/validation scaffold |
| `supabase/` | SQL migrations |
| `tests/` | Runtime, security, integration, UI and OS tests |
| `scripts/` | Verification and operational scripts |
| `docs/` | Architecture, policies, runbooks and project documentation |

## Getting started

### Requirements

- Node.js 22.18 or newer.
- npm.
- Docker/Compose, Wrangler or other toolchains only for the specific local services being used.

### Install and verify

```bash
npm ci
npm test
npm run typecheck
npm run build:matrix-console
npm run typecheck:matrix-console
npm run test:matrix-console
npm run verify-agent
npm run check:authority-boundary
```

Useful targeted checks are also declared in `package.json`, including gateway, contract, agent, workforce, D1, webhook, event-pipeline and local-Ollama tests.

Run each command in the documented environment and inspect its actual exit status. Some tests require local services or explicit environment configuration. Do not treat a local check as a live production health check.

## Primary documentation

| Document | Purpose |
|---|---|
| [Project Guide](docs/PROJECT-GUIDE.md) | Product purpose, capabilities, stack, operations and boundaries |
| [Project Source Information](docs/PROJECT-SOURCE-INFORMATION.md) | Standalone context/source file for Project Knowledge and agent onboarding |
| [Feature Inventory](docs/FEATURE-INVENTORY.md) | Evidence-based status of implemented, partial, gated and planned features |
| [System Architecture](docs/SYSTEM-ARCHITECTURE.md) | Current component boundaries and request/data flows |
| [Roadmap](docs/ROADMAP.md) | Prioritized integration and acceptance sequence |
| [Core Architecture](docs/CORE-ARCHITECTURE.md) | Master Intelligence, integration gateway, project binding and model routing |
| [Agent Routing](docs/AGENT-ROUTING.md) | Skills, profiles, workflow prompts and plan-only boundary |
| [MCP and OAuth](docs/MCP-OAUTH.md) | MCP transport, OAuth routes and production activation gates |
| [Durable Transaction Runtime](docs/DURABLE-TRANSACTION-RUNTIME.md) | D1 execution lifecycle and its current integration boundary |
| [Matrix IDE](docs/MATRIX-IDE.md) | IDE capabilities and documented limitations |
| [Deployment Readiness](docs/DEPLOYMENT.md) | Persistence and deployment requirements |
| [Connector Architecture](docs/RADARMATRIX-DISTRIBUTION-AND-CONNECTOR-ARCHITECTURE.md) | Provider lifecycle, publishing policy and approvals |
| [Operating Environment Programme](docs/RADARMATRIX-OPERATING-ENVIRONMENT-COMPLETION.md) | Cloud workstation, IDE, runtime and OS completion requirements |

The root [ARCHITECTURE.md](ARCHITECTURE.md) is an earlier MCP-foundation architecture document. Use [System Architecture](docs/SYSTEM-ARCHITECTURE.md) for the consolidated current repository map and read specialist documents for their precise subsystem contracts.

## Research baseline and current status

The documentation package was prepared against `main` commit `747cc2381d368147821007be6d06ef2c5c393ace` on 31 December 2026. At that snapshot, GitHub reported the default branch as unprotected. The latest full main-branch CI run inspected was successful on 29 December 2026; separate 31 December feature-branch PR #84 runs reported failures in the workforce and RADAR OS scaffold test jobs. These results are branch-specific and must not be conflated.

No production deployment, provider account, secret store, cloud VM or live database was changed or health-checked as part of this documentation work.

## License

MIT
