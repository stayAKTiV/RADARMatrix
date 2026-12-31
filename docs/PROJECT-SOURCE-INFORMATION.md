# RADARMatrix — Project Source Information

> **Purpose:** Standalone source/context document for Project Knowledge, agent onboarding and future RADARMatrix work.  
> **Project:** RADARMatrix  
> **Owner:** RADARCharts by REM / Royal Empire Management  
> **Repository:** https://github.com/stayAKTiV/RADARMatrix  
> **Default branch at research:** `main`  
> **Research snapshot:** 31 December 2026  
> **Main commit inspected:** `747cc2381d368147821007be6d06ef2c5c393ace`  
> **Repository visibility:** Public GitHub repository; application policy is private founder-only.  
> **Package version:** `0.9.0`  
> **Runtime requirement:** Node.js `>=22.18`  
> **License:** MIT

## 1. Canonical project definition

RADARMatrix is the founder-controlled AI intelligence, orchestration, memory and execution environment for RADARCharts by REM and Royal Empire Management (REM).

It is intended to unify:
- Institutional and project knowledge.
- Persistent memory and source retrieval.
- Specialist agent profiles and skill libraries.
- Model/provider selection and invocation.
- Task planning, queues, workers and governed execution.
- External service integrations.
- Operator console, Matrix IDE and Halo OS surfaces.
- Workspace management, operational monitoring and audit evidence.

The goal is one persistent intelligence layer that understands the REM ecosystem, coordinates its specialist capabilities and turns authorized instructions into verifiable outcomes.

This is a product direction, not a statement that all subsystems are production-complete.

## 2. Product identity and operating constraints

- Product owner: RADARCharts by REM / Royal Empire Management.
- Primary target domain: `matrix.remradar.com`.
- Intended operator model: one founder-controlled operator by default.
- Not a public SaaS, public chatbot, public agent marketplace or anonymous developer service.
- CZA OF REM is the executive intelligence twin; it is not the human founder, legal signatory or account owner.
- Founder authority remains exclusive unless a narrow permission is explicitly delegated.
- Default infrastructure and model policy favors open-source and free/low-cost services.
- Do not assume paid subscriptions, provider quotas or third-party free tiers are approved or guaranteed.
- Use mobile-first operator workflows; the founder's primary access may be an iPhone.
- Never expose API keys, tokens, passwords, signing material or secret values in source, browser bundles, prompts or logs.

## 3. Product invariants

1. **One Matrix brain:** console, API, MCP, IDE and future messaging surfaces should use a consistent identity, memory policy, project registry, agent registry, task ledger, audit and approval model.
2. **No fake integrations:** catalogue presence, adapter implementation, credentials, authorization, connectivity and successful action are separate lifecycle states.
3. **Prepare is not Execute:** plans, drafts, queue records and approval requests are not completed actions.
4. **Least privilege:** skills and agent profiles do not grant tool permissions.
5. **Plan-only profiles:** `apps/agent-skills/registry.json` and `agent-routing.cjs` enforce `accessMode: plan_only`, empty `allowedMcpTools` and bounded specialist selection.
6. **Founder approval:** public publishing, external communications, paid spend, deletion, permission/credential changes, repository merges and production deployment require explicit approval.
7. **Project sovereignty:** RADARSite, RADARMe, RADARKit, reCODE, Cineman, dUMb and other REM products keep their own repositories and source-of-truth data.
8. **Truthful UI:** unavailable, local fallback, demo, configured, authorized, running and verified states must not be conflated.
9. **Recoverability:** business knowledge, task history, workspace data and audit records need export, backup and restore paths.
10. **No secrets in context files:** record configuration variable names and purpose, never values.

## 4. Ecosystem relationships

| Project | Function |
|---|---|
| RADARSite | Public website, editorial content, release metadata and publishing primitives |
| RADARMe | Artist Success Operating System / artist workspace |
| RADARKit | Artist tools and service surface |
| reCODE | Development workstation environment |
| Cineman | Entertainment application |
| dUMb | Podcast production operating system |
| Halo OS | Desktop-style operating shell |
| RADAR OS | Proposed Linux foundation beneath Halo OS |
| RADAR Vibe Queue | Portable specialist skills and workflow prompt source |
| RADARMatrix | Central intelligence, orchestration and governed execution layer |

Matrix integrates and coordinates; it does not replace the source-of-truth responsibilities of the other projects.

## 5. Repository map

| Path | Role |
|---|---|
| `apps/matrix-console/` | React/Vite operator console, neural navigation, IDE and Halo shell |
| `apps/matrix-api/` | HTTP API, founder auth, workspace, model and integration composition |
| `apps/mcp-server/` | MCP transport/gateway, OAuth, runtime, agents, memory, routing and execution |
| `apps/agent-skills/` | Agent profiles, vendored skills, workflow prompts, knowledge index and integrity manifest |
| `apps/execution-host/` | Optional token-authenticated remote execution service |
| `apps/brand-studio/` | Brand asset/command-centre workload |
| `apps/browser-extension/` | Browser extension integration |
| `apps/naruto-fight-archive/` | Archive catalogue and Shorts production workload |
| `packages/contracts/` | Shared contracts |
| `packages/llm-catalog/` | Model/provider catalogue |
| `infra/cloud-desktop/` | Persistent code-server and optional XFCE desktop deployment assets |
| `infra/cloud-server/` | Cloud server stack |
| `infra/cloudflare/` | Cloudflare Worker and infrastructure configuration |
| `infra/oci-arm64/` | OCI/ARM64 infrastructure work |
| `infra/ollama/` | Local inference stack |
| `os/radar-os/` | RADAR OS development/validation scaffold |
| `supabase/` | SQL migrations |
| `tests/` | Unit, integration, security, API, UI and OS tests |
| `scripts/` | Verification, deployment readiness, skill and operational scripts |
| `docs/` | Architecture, policy, runbooks and implementation reports |
| `.github/workflows/` | CI, health, security and deployment workflows |

## 6. Core implementation components

### Console and API
- `apps/matrix-console/src/App.tsx`: console shell and module navigation.
- `apps/matrix-console/src/AuthGate.tsx`: authentication gate.
- `apps/matrix-console/src/HaloDesktop.tsx`: Halo desktop shell.
- `apps/matrix-console/src/components/neural-core/NeuralBrainCore.js`: Canvas 2D brain renderer.
- `apps/matrix-console/src/components/neural-core/NeuralNodeRegistry.ts`: node/module mapping.
- `apps/matrix-console/src/ide/MatrixIDE.tsx`: Matrix IDE workbench.
- `apps/matrix-console/src/ide/remoteWorkspace.ts`: authenticated remote workspace client.
- `apps/matrix-api/server.mjs`: API composition root.
- `apps/matrix-api/workspace.mjs`: confined project workspace service.
- `apps/matrix-api/remote-execution.mjs`: remote execution host client.

### MCP, intelligence and agents
- `apps/mcp-server/src/mcp-server.ts`: MCP Streamable HTTP transport.
- `apps/mcp-server/src/mcp-gateway.ts`: MCP request gateway.
- `apps/mcp-server/src/chatgpt-app-contract.ts`: MCP tool contracts.
- `apps/mcp-server/src/auth/oauth-server.ts`: OAuth authorization-code + PKCE implementation.
- `apps/mcp-server/src/runtime/master-intelligence.cjs`: Master Intelligence orchestration.
- `apps/mcp-server/src/runtime/master-intelligence-execution.cjs`: separate execution engine.
- `apps/mcp-server/src/runtime/agent-routing.cjs`: deterministic plan-only specialist router.
- `apps/mcp-server/src/runtime/agent-workforce.cjs`: department/workforce model.
- `apps/mcp-server/src/runtime/task-queue.cjs`: task queue.
- `apps/mcp-server/src/runtime/worker.cjs`: worker execution.
- `apps/mcp-server/src/runtime/memory-store.cjs` and `memory-store-durable.cjs`: memory stores.
- `apps/mcp-server/src/runtime/repo-knowledge.cjs` and `local-rag.cjs`: retrieval and knowledge.
- `apps/mcp-server/src/runtime/model-router.cjs`, `llm-providers.cjs`, `model-provider.cjs`: model routing/provider invocation.
- `apps/mcp-server/src/runtime/integration-catalogue.cjs`, `integration-gateway.cjs`, `integration-health.cjs`: integration lifecycle and health.

### Execution and infrastructure
- `apps/execution-host/server.mjs`: isolated token-authenticated remote command host.
- `apps/mcp-server/src/runtime/durable-execution/`: D1 transaction runtime and Worker composition.
- `infra/cloud-desktop/docker-compose.yml`: code-server desktop deployment.
- `infra/cloud-desktop/docker-compose.gui.yml`: optional XFCE GUI desktop deployment.
- `os/radar-os/`: Debian Live manifests, build scripts, QEMU and validation tests.

## 7. Technical stack

Observed stack:
- Node.js `>=22.18`.
- JavaScript and TypeScript.
- React, Vite and CodeMirror 6.
- `@modelcontextprotocol/sdk`.
- Node HTTP services and modular CommonJS runtime modules.
- Model catalogue/provider adapters and local Ollama integration.
- File-backed stores, Cloudflare D1 runtime/schema, Supabase adapter/migrations.
- Docker Compose, Cloudflare Workers, code-server, optional XFCE Webtop, OCI/ARM64 work.
- Node test runner, TypeScript compiler, shell validation tests and GitHub Actions.

Root `package.json` reports `radarmatrix@0.9.0`, MIT and Node `>=22.18`. Its description and the old README retain legacy integration-foundation wording; the package version was not changed by this documentation update.

## 8. Key capabilities and status

| Capability | Status and boundary |
|---|---|
| Matrix Console | Implemented; current UI build/typecheck/smoke scripts exist |
| Neural Console | Implemented; Canvas 2D renderer, node registry and panels |
| Matrix API | Implemented; production deployment state must be checked separately |
| MCP transport | Implemented and tested on loopback; target-domain production endpoint unverified |
| OAuth authorization flow | Implemented and tested locally; live external client flow unverified |
| Agent skills | Vendored and integrity-indexed; guidance only |
| Specialist router | Implemented; plan-only and zero tool grants |
| Master Intelligence | Orchestration component implemented; creates tracked plans/tasks |
| Execution engine | Separate module and tests exist; production end-to-end flow needs acceptance |
| Task queue and worker | Runtime components exist; production durability/scale not established by local tests |
| D1 durable transaction runtime | Local implementation; disabled and not integrated into production |
| Memory/RAG | Local/durable adapters exist; canonical production persistence unresolved |
| Model routing | Catalogue and provider adapters exist; provider health is account/config dependent |
| Integration gateway | Lifecycle/catalogue/health foundation exists; per-provider authorization unverified |
| Matrix IDE | Editor plus authenticated server workspace and local fallback |
| Execution host | Real isolated command service implemented; deployment/configuration required |
| Cloud desktop | Code-server and GUI deployment assets exist; persistent VM provisioning required |
| Halo OS | Desktop shell/navigation, not complete OS |
| RADAR OS | Stage 0.1 development/validation scaffold; not a bootable release |
| Brand Studio / Browser extension / Shorts | Separate implemented or partial workloads; production action scope varies |

For precise per-feature evidence, see `docs/FEATURE-INVENTORY.md`.

## 9. Build and verification commands

Core:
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

Other targeted scripts are listed in root `package.json`. Run only when their prerequisites and environment are available. A successful local test is not a production deployment check.

## 10. Known limitations and unresolved decisions

- Production MCP at `https://matrix.remradar.com/mcp` has not been proven by this repository inspection.
- The OAuth flow has loopback test evidence; production issuer, client registration, scopes and revocation require live acceptance.
- Agent registry remains plan-only and has no MCP tool grants.
- The separate Master Intelligence execution engine exists; the deployed end-to-end composition is not certified here.
- D1 durable transaction Worker is local-only/unintegrated and disabled by default.
- Prior Supabase project is documented as deleted; replacement production persistence is pending.
- Matrix IDE uses server workspace only when API and project roots are configured; otherwise it uses a local fallback.
- Real remote terminal execution requires a separately configured and protected execution host.
- Cloud desktop assets require a persistent cloud VM and private authenticated access.
- RADAR OS is not a bootable release.
- Provider catalogues and ChatGPT-connected apps do not prove Matrix server authorization.
- GitHub reports the default `main` branch as unprotected in the audit snapshot.
- Main-branch full CI last observed successful on 29 December 2026; 31 December PR #84 feature-branch CI had workforce and OS scaffold failures. See feature inventory for details.

## 11. Product authority and safety

Founder approval is required for:
- Public publishing and external communications.
- Paid spend, budget changes and purchases.
- Production deployments and repository merges.
- Deletion or disclosure of sensitive data.
- Credential, permission or account changes.
- Legal, contractual, financial or reputational commitments.

Agents may inspect, research, plan, draft, test in isolated branches, monitor and perform explicitly delegated low-risk maintenance within their grants.

## 12. Primary source files and documents

- `README.md`
- `package.json`
- `ARCHITECTURE.md`
- `SECURITY.md`
- `HANDOFF.md`
- `docs/CORE-ARCHITECTURE.md`
- `docs/AGENT-ROUTING.md`
- `docs/DURABLE-TRANSACTION-RUNTIME.md`
- `docs/RADARMATRIX-PRIVATE-FOUNDER-INSTANCE.md`
- `docs/MCP-OAUTH.md`
- `docs/NEURAL-CORE-CONSOLE.md`
- `docs/MATRIX-IDE.md`
- `docs/DEPLOYMENT.md`
- `docs/RADARMATRIX-DISTRIBUTION-AND-CONNECTOR-ARCHITECTURE.md`
- `docs/RADARMATRIX-OPERATING-ENVIRONMENT-COMPLETION.md`
- `docs/REM-INSTITUTIONAL-CONTEXT.md`
- `infra/cloud-desktop/README.md`
- `infra/cloud-desktop/README-GUI.md`
- `os/radar-os/README.md`
- `apps/agent-skills/README.md`

## 13. Research and evidence method

This source document was prepared from the GitHub repository metadata, current main-branch tree, package manifest, README, source entry points, specialist runtime modules, architecture/security/deployment documents, feature-specific documentation, recent pull requests and available GitHub Actions workflow results.

The audit was read-only. No production endpoint, live provider account, secret store, Render service, Cloudflare production configuration, VM or database was changed or independently health-checked.

Treat status claims as valid for the stated snapshot only. Recheck the repository commit, workflows, deployments and provider connections before consequential decisions.
