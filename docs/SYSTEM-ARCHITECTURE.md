# RADARMatrix — System Architecture

> Current architecture map for the RADARMatrix repository. This document consolidates the current subsystem boundaries; older documents such as the root `ARCHITECTURE.md` describe earlier MCP-foundation designs and should be read as historical/specialist references where their scope differs.

## 1. System context

RADARMatrix is the private intelligence and orchestration environment for REM. Its system boundary includes the operator console, API, MCP gateway, agent and model runtime, memory and knowledge stores, integration adapters, execution services, and deployment infrastructure.

Connected REM projects remain independent systems and sources of truth.

```mermaid
flowchart TB
  F[Founder / Authorized Operator]
  UI[Matrix Console]
  CHAT[ChatGPT / External MCP Client]
  IDE[Matrix IDE / Halo Shell]
  F --> UI
  F --> IDE
  UI --> API[Matrix API]
  IDE --> API
  CHAT --> MCP[MCP Transport and Gateway]
  API <--> MCP

  API --> AUTH[Identity / AuthN / AuthZ]
  MCP --> AUTH
  AUTH --> MI[Master Intelligence]
  MI --> CTX[Project Context + Memory + Knowledge]
  MI --> ROUTER[Agent Router + Skill Loader]
  MI --> MODELS[Model Router + Provider Adapters]
  MI --> QUEUE[Task Queue / Execution Engine]
  QUEUE --> WORKER[Worker Runtime]
  WORKER --> RECEIPT[Execution Receipts + History]
  API --> INTEGRATIONS[Integration Gateway]
  WORKER --> INTEGRATIONS
  API --> WORKSPACE[Confined Workspace Service]
  API --> REMOTE[Optional Remote Execution Host]
  API --> STORE[Persistence Adapters]
  MCP --> D1[Separate D1 Durable Transaction Worker]
  D1 -. disabled / not integrated .-> STORE

  INTEGRATIONS --> PROVIDERS[GitHub / Cloudflare / Gmail / Other Authorized Providers]
  STORE --> DATA[Local Stores / D1 / Supabase Adapter]
  UI --> HALO[Halo OS Shell]
  HALO --> DESKTOP[Optional Cloud Desktop]
  DESKTOP --> HOST[Provisioned Persistent VM]
  CTX --> PROJECTS[REM Project Repositories and Services]
```

The diagram describes component relationships and intended flow, not proof that every arrow is deployed or active. In particular, provider connections, remote execution, D1 transaction processing and cloud desktop access are conditional on configuration, authorization and acceptance.

## 2. Runtime and ownership boundaries

| Layer | Main owner | Responsibility |
|---|---|---|
| Operator experience | `apps/matrix-console/` | Console UI, module routing, neural navigation, IDE and Halo shell |
| HTTP API | `apps/matrix-api/` | Authenticated API routes and composition of runtime services |
| MCP boundary | `apps/mcp-server/src/mcp-server.ts`, `mcp-gateway.ts` | External tool protocol, validation and workspace-scoped dispatch |
| Authentication | `apps/matrix-api/*auth*`, `apps/mcp-server/src/auth/` | Founder session, Cloudflare Access, OAuth and token validation |
| Authorization | Gateway, membership, policy and approval modules | Principal, workspace, role, scope and action checks |
| Master Intelligence | `master-intelligence.cjs` | Intake, classification, routing and tracked task planning |
| Agent registry | `apps/agent-skills/`, `agent-routing.cjs` | Specialist metadata, skills and bounded plan-only routing |
| Execution runtime | `master-intelligence-execution.cjs`, `task-queue.cjs`, `worker.cjs` | Task execution, lifecycle and receipts |
| Models | `packages/llm-catalog/`, provider modules | Capability catalogue, provider calls and model receipts |
| Memory/knowledge | Memory, RAG and repository-knowledge modules | Retrieval, durable context and project knowledge |
| Integrations | Integration catalogue/gateway and provider adapters | External connection lifecycle, health and scoped actions |
| Workspace | `apps/matrix-api/workspace.mjs` | Confined project file access and read-only Git/terminal functions |
| Remote execution | `apps/execution-host/`, `remote-execution.mjs` | Optional authenticated isolated shell and project operations |
| Durable transaction Worker | `durable-execution/`, Wrangler config | Separate D1-backed transaction lifecycle; currently disabled/unintegrated |
| Desktop infrastructure | `infra/cloud-desktop/`, `infra/cloud-server/` | Code-server and optional XFCE GUI desktop on a provisioned VM |
| OS engineering | `os/radar-os/` | Debian Live-based OS development and validation scaffold |

## 3. Core request lifecycle

```mermaid
sequenceDiagram
  actor Founder
  participant Console as Matrix Console / API
  participant Auth as AuthN + AuthZ
  participant MI as Master Intelligence
  participant Context as Project Context + Memory
  participant Router as Specialist Router
  participant Model as Model Provider
  participant Queue as Task Queue / Worker
  participant Approval as Founder Approval
  participant Audit as Receipt / Audit Store

  Founder->>Console: Submit instruction
  Console->>Auth: Authenticate and authorize request
  Auth-->>Console: Verified principal + workspace + scopes
  Console->>MI: Normalized request
  MI->>Context: Resolve project context and sources
  Context-->>MI: Retrieved evidence
  MI->>Router: Select bounded specialist route
  Router-->>MI: Plan-only specialist selection
  MI->>Model: Resolve permitted model route
  Model-->>MI: Model response or explicit failure
  MI->>Queue: Create tracked task(s)
  alt Consequential action
    Queue->>Approval: Await founder approval
    Approval-->>Queue: Approved / rejected
  else Low-risk delegated task
    Queue->>Queue: Continue within granted scope
  end
  Queue->>Audit: Persist status and execution evidence
  Audit-->>Console: Verifiable result state
  Console-->>Founder: Report outcome and remaining gates
```

This is the target governed lifecycle. The current repository contains separate components for these stages, but the agent profile router itself remains plan-only and has no MCP tool grants. A complete production workflow must be verified at the deployed composition boundary.

## 4. Agent and skill boundary

The agent system has distinct layers:

1. **Upstream skill corpus:** reusable specialist knowledge from RADAR Vibe Queue.
2. **Workflow prompts:** task recipes and routing prompts.
3. **Agent profiles:** role metadata, skills and routing categories.
4. **Deterministic router:** chooses bounded specialists and creates plans.
5. **Master Intelligence:** coordinates context, routing, task creation and approvals.
6. **Execution engine:** runs approved work through queues, workers and provider/model adapters.
7. **Tool authority:** separate credentials, tool scopes, project roots and approvals.

The registry enforces `plan_only`, an empty `allowedMcpTools` array and a bounded specialist count. A skill or agent profile cannot grant access by implication.

The separate Master Intelligence execution engine and worker runtime must not be confused with the plan-only agent registry. Their integration and deployment status should be recorded independently.

## 5. Identity, authorization and trust

The default instance is private and founder-operated.

Required controls:
- Authenticate the founder/operator before accessing private Matrix surfaces.
- Resolve every request to a verified principal and workspace.
- Derive roles and permissions from trusted membership/authorization records, not caller-supplied identity fields.
- Keep browser, API, MCP, IDE, terminal and messaging access under a consistent authority policy.
- Store credentials only in server-side secret management.
- Verify webhook signatures and pair messaging identities through an authenticated challenge.
- Keep external publishing, outbound communications, paid spend, deletion, permission changes, repository merge and production deployment behind explicit approval.
- Preserve audit evidence and emergency revocation.

CZA OF REM is an executive intelligence agent, not the founder's legal identity or unrestricted authority.

## 6. Persistence and state ownership

Persistence is currently heterogeneous:
- Local/file-backed memory and task history.
- Repository-backed skill and project knowledge.
- Cloudflare D1 schema and a separate durable transaction Worker.
- Supabase adapter and SQL migrations.
- R2-related backup/storage infrastructure.

The D1 transaction runtime document says the Worker is local-only/unintegrated and disabled by default. The deployment document says the previous Supabase project was deleted and replacement is pending. Therefore, no single production persistence service should be described as the canonical system of record until the replacement and service ownership are explicitly selected and verified.

Recommended canonical state ownership to formalize:
- Identity and membership.
- Project and agent registry.
- Conversation and task history.
- Approval and execution ledger.
- Institutional/project memory.
- Integration connection metadata (not secret values).
- Audit and provider execution receipts.
- Workspace files and backup snapshots.

## 7. External integration lifecycle

An integration should progress through explicit states:

`DISCOVERED → ADAPTER_IMPLEMENTED → AUTHENTICATION_REQUIRED → AUTHENTICATED → AUTHORIZATION_REQUIRED → AUTHORIZED → CONNECTION_TESTED → AVAILABLE`

Operational states include `DEGRADED`, `UNAVAILABLE`, `REVOKED` and `DISABLED`.

Do not mark an integration available because:
- it appears in a catalogue;
- a credential variable name exists;
- an OAuth button is rendered;
- an adapter module exists;
- a unit test uses a mock.

Availability requires the relevant account authorization and a successful live health check. ChatGPT's own connected-app credentials are not automatically available to the Matrix server.

## 8. IDE and execution boundary

The IDE can operate in a browser-local fallback mode or use an authenticated server workspace.

The Matrix API workspace service:
- exposes only explicitly registered project roots;
- confines paths and rejects traversal/symlink escapes;
- performs bounded text-file writes;
- provides read-only Git inspection;
- exposes an allowlist of read-only terminal commands.

The optional execution host:
- requires a server-held bearer token;
- requires explicitly registered project roots;
- runs allowlisted commands without invoking a shell;
- confines persistent working directories to the selected project;
- enforces output, timeout and session limits;
- writes action audit records.

The IDE must display the real capability mode. A browser-local virtual terminal must never be presented as a remote shell.

## 9. Deployment topology

The repository contains multiple deployment targets and supporting assets:
- Matrix API and console deployment.
- Cloudflare Worker/MCP and event infrastructure.
- Separate D1 durable transaction Worker.
- Optional remote execution host.
- Code-server and optional XFCE desktop containers on a persistent VM.
- Local Ollama stack.
- OCI/ARM64 and RADAR OS build work.

These components do not automatically share one deployment lifecycle. Maintain a deployment matrix recording service owner, repository path, host/provider, domain/route, build command, runtime command, environment variable names, storage, health endpoint, authentication boundary, rollback and last verified commit.

The intended primary domain is `matrix.remradar.com`. A live route, DNS record or Render service entry is not proof of end-to-end application health.

## 10. Key source files

| Source | Purpose |
|---|---|
| `apps/matrix-api/server.mjs` | Matrix API composition root |
| `apps/matrix-api/workspace.mjs` | Confined workspace API service |
| `apps/matrix-api/remote-execution.mjs` | Remote execution host client |
| `apps/mcp-server/src/mcp-server.ts` | MCP transport |
| `apps/mcp-server/src/mcp-gateway.ts` | MCP request and tool gateway |
| `apps/mcp-server/src/chatgpt-app-contract.ts` | Tool schemas and contracts |
| `apps/mcp-server/src/auth/oauth-server.ts` | OAuth authorization flow |
| `apps/mcp-server/src/runtime/master-intelligence.cjs` | Master Intelligence intake/orchestration |
| `apps/mcp-server/src/runtime/master-intelligence-execution.cjs` | Execution engine |
| `apps/mcp-server/src/runtime/agent-routing.cjs` | Plan-only specialist router |
| `apps/mcp-server/src/runtime/task-queue.cjs` | Task queue |
| `apps/mcp-server/src/runtime/worker.cjs` | Worker runtime |
| `apps/mcp-server/src/runtime/memory-store-durable.cjs` | Durable memory adapter |
| `apps/mcp-server/src/runtime/model-router.cjs` | Model routing |
| `apps/mcp-server/src/runtime/integration-gateway.cjs` | Integration lifecycle gateway |
| `apps/execution-host/server.mjs` | Optional isolated execution service |
| `apps/matrix-console/src/App.tsx` | Console shell |
| `apps/matrix-console/src/components/neural-core/NeuralBrainCore.js` | Neural renderer |
| `apps/matrix-console/src/ide/MatrixIDE.tsx` | IDE surface |
| `infra/cloud-desktop/` | Cloud desktop deployment assets |
| `os/radar-os/` | RADAR OS scaffold |

## 11. Architecture decisions to close

1. Select and document the canonical production persistence architecture.
2. Document the service/deployment topology for `matrix.remradar.com`.
3. Define the production boundary between plan-only specialist profiles and the separately governed execution engine.
4. Verify the external MCP endpoint and production OAuth issuer/client lifecycle.
5. Define the one shared principal/permission model across Console, API, MCP, IDE, remote execution and future messaging.
6. Complete the deployment/health/backup story for the cloud desktop and execution host.
7. Keep the RADAR OS milestone and acceptance criteria independent from Halo OS UI completion.
