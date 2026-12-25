# Core Architecture — Master Intelligence, Integration Gateway, Project Binding & Model Routing

## Status

**Implemented** — runtime modules with comprehensive test coverage. All four modules are pure Node.js CommonJS modules with no external dependencies beyond the existing codebase.

## Overview

This milestone builds the core orchestration architecture of RADARMatrix:

1. **Master Intelligence** — central reasoning and orchestration layer
2. **Integration Gateway** — authoritative runtime for external application connections
3. **Project Binding** — canonical project registration and access control
4. **Model Router** — capability-aware model selection from the 36-provider catalog

## Architecture

```
                    ┌─────────────────────────┐
                    │   Founder Authority     │
                    │  (approvals, emergency  │
                    │     stop, RBAC)         │
                    └───────────┬─────────────┘
                                │
                    ┌───────────▼─────────────┐
                    │  Master Intelligence    │
                    │  (master-intelligence   │
                    │     .cjs)               │
                    │  • Domain classification│
                    │  • Consequential action │
                    │    detection            │
                    │  • Routing & enqueue    │
                    │  • Approval queue       │
                    └───────────┬─────────────┘
                                │
              ┌─────────────────┼─────────────────┐
              │                 │                 │
    ┌─────────▼──────┐  ┌──────▼────────┐  ┌──────▼──────────┐
    │ Integration    │  │ Project       │  │ Model Router    │
    │ Gateway        │  │ Binding       │  │                 │
    │                │  │               │  │ • 11 routing    │
    │ • Lifecycle    │  │ • Registration│  │   profiles      │
    │   states       │  │ • Validation  │  │ • Capability    │
    │ • Health       │  │ • Approval    │  │   gating        │
    │   checks       │  │ • Isolation   │  │ • Fallback      │
    │ • Assignments  │  │ • Access      │  │   chains        │
    │ • Revocation   │  │   control     │  │                 │
    └────────────────┘  └───────────────┘  └─────────────────┘
              │                 │                 │
              └─────────────────┼─────────────────┘
                                │
                    ┌───────────▼─────────────┐
                    │   Durable Task Queue    │
                    │   (task-queue.cjs)      │
                    │   • Leases              │
                    │   • Retry / DLQ         │
                    │   • Approval gates      │
                    └───────────┬─────────────┘
                                │
                    ┌───────────▼─────────────┐
                    │   Worker Runtime        │
                    │   (worker.cjs)          │
                    │   • Claim & execute     │
                    │   • Verify results      │
                    │   • Never self-approve  │
                    └─────────────────────────┘
```

## Modules

### `apps/mcp-server/src/runtime/master-intelligence.cjs`

The central orchestration layer. Receives incoming requests, classifies the business domain, detects consequential actions, routes through the existing deterministic planner, and enqueues tracked tasks.

**Key functions:**
- `createMasterIntelligence({ queue, now, router })` — create an orchestrator instance
- `intake(request, { workspaceId, projectId, enqueue, priority })` — classify and route a request
- `status(requestId)` — track task status for a request
- `approvalQueue()` — list tasks awaiting founder approval
- `approve(taskId, { approvedBy })` / `reject(taskId, { rejectedBy })` — resolve approval gates
- `systemStatus()` — queue-wide summary
- `classifyDomain(text)` — classify business domain from keywords
- `detectConsequential(text)` — detect actions requiring founder approval

**Design rules:**
1. PLAN ≠ EXECUTION — the Master Intelligence plans and enqueues; the worker executes
2. Consequential actions (publish, deploy, delete, advertising spend, etc.) always require founder approval
3. Every enqueued task carries a `correlationId` linking it to the originating request

### `apps/mcp-server/src/runtime/integration-gateway.cjs`

The authoritative runtime for external application connections, extending the static `integration-catalogue.cjs`.

**Integration lifecycle states:**
`DISCOVERED` → `ADAPTER_IMPLEMENTED` → `AUTHENTICATION_REQUIRED` → `AUTHENTICATED` → `AUTHORIZATION_REQUIRED` → `AUTHORIZED` → `CONNECTION_TESTED` → `AVAILABLE` (with `DEGRADED`, `UNAVAILABLE`, `REVOKED`, `DISABLED` as operational states)

**Key functions:**
- `createIntegrationGateway({ catalogueData, now, env })` — create a gateway instance
- `list({ category, state })` — list integrations with optional filters
- `getRecord(id)` — get a single integration
- `transition(id, to, { reason, actor })` — transition lifecycle state (validated)
- `recordHealthCheck(id, { available, latencyMs, detail })` — record a live connection check
- `assign(id, { type, targetId, scopes, grantedBy })` — assign to project/department/agent
- `unassign(id, { type, targetId })` — revoke an assignment
- `checkAccess(id, { type, targetId })` — check if a target may use an integration
- `revoke(id, { reason, revokedBy })` — revoke an integration (removes all assignments)
- `disable(id)` / `enable(id)` — disable/re-enable an integration
- `audit({ integrationId, event })` — query the audit log
- `summary()` — gateway-wide statistics

**Design rules:**
1. A catalogue record existing is NOT proof of operational status — connection state is UNKNOWN until a live check proves otherwise
2. Credentials are NEVER stored or returned — only env-var NAMES are tracked
3. Revocation removes all assignments and is auditable

### `apps/mcp-server/src/runtime/project-binding.cjs`

Canonical project registration and access control. A project is more than a repository URL.

**Project lifecycle states:**
`PROPOSED` → `VALIDATING` → `PENDING_APPROVAL` → `ACTIVE` (with `SUSPENDED`, `DEACTIVATED`)

**Key functions:**
- `createProjectBinding({ registryPath, agentRegistryPath, now, initialProjects })` — create a binding registry
- `register(project)` — register a new project proposal (status: PROPOSED)
- `transition(id, to, { reason, actor })` — transition project state (validated)
- `validate(id)` — validate referenced skills/agents against registries
- `generateCapabilityProfile(id)` — generate a capability profile after validation
- `submitForApproval(id, { submittedBy })` — submit for owner approval
- `approve(id, { approvedBy, note })` — owner approves and activates
- `reject(id, { rejectedBy, reason })` — owner rejects
- `suspend(id)` / `reactivate(id)` — suspend/reactivate an active project
- `checkAgentAccess(projectId, agentId)` — enforce project isolation
- `checkIntegrationAccess(projectId, integrationId)` — check integration permissions
- `audit({ projectId, event })` — query the audit log
- `summary()` — registry-wide statistics

**Design rules:**
1. Registration ≠ activation — PROPOSED projects grant no access
2. No broad repository or production access is granted simply because a project was registered
3. Project isolation: an agent must be explicitly bound to a project to access its context

### `apps/mcp-server/src/runtime/model-router.cjs`

Capability-aware model selection from the 36-provider catalog (`packages/llm-catalog/catalog.json`).

**Routing profiles:**
`BEST_REASONING`, `BEST_CODING`, `LOWEST_COST`, `LOCAL_FIRST`, `FREE_TIER_FIRST`, `FASTEST_AVAILABLE`, `MULTIMODAL`, `AUDIO_SPECIALIST`, `IMAGE_SPECIALIST`, `VIDEO_SPECIALIST`, `EMBEDDING_AND_RERANKING`

**Key functions:**
- `createModelRouter({ env, now })` — create a router instance
- `listProfiles()` — list all routing profiles
- `getProfile(id)` — get a single profile
- `listModels({ profileId, capability, configuredOnly })` — list models with capability filtering
- `route(profileId, { limit, configuredOnly, exclude })` — select best models for a profile
- `fallbackChain(capability, { exclude, limit })` — build a capability-compliant fallback chain
- `configuredProviders()` — list providers with configured status (names only, never values)
- `summary()` — catalog statistics
- `modelCapabilities(modality)` — extract normalized capabilities from a modality string
- `satisfiesProfile(model, profile)` — check if a model satisfies a profile
- `parseContext(context)` — parse context strings like "128K" into numbers

**Design rules:**
1. CAPABILITY GATE — a model is never selected if its modality lacks the required capability
2. Catalog modality/context/rateLimit are metadata from public documentation — not live-verified
3. Credentials are never read or returned — only configured status by provider name

## Tests

Four new test suites (118 checks total):

| Suite | Checks | Covers |
|-------|--------|--------|
| `tests/master-intelligence.test.mjs` | 20 | Domain classification, consequential detection, intake, enqueue, status, approvals |
| `tests/integration-gateway.test.mjs` | 31 | Lifecycle states, health checks, assignments, access control, revocation, audit |
| `tests/project-binding.test.mjs` | 32 | Registration, validation, approval workflow, isolation, suspension, audit |
| `tests/model-router.test.mjs` | 35 | Capability extraction, profile satisfaction, routing, fallback, credential safety |

Run with:
```bash
npm test
```

## Known Limitations

1. **No live provider invocation** — the Model Router selects candidates but does not invoke models. Invocation goes through the existing `model-provider.cjs` bridge.
2. **No OAuth flow implementation** — the Integration Gateway tracks authentication state but does not implement OAuth redirect flows. This requires owner action per provider.
3. **No scheduled execution** — the scheduler (`scheduler.cjs`) requires manual ticks. No cron or Cloudflare Scheduled Worker is assumed provisioned.
4. **File-backed persistence** — the task queue uses file-backed storage. D1-backed persistence is a future milestone.
5. **Catalog metadata not live-verified** — model capabilities, context limits and rate limits are compiled from public documentation, not verified against live provider APIs.

## Required Owner Actions

1. **Configure provider credentials** — set the appropriate environment variables for desired LLM providers (see `packages/llm-catalog/catalog.json` for `credentialEnv` names)
2. **Authorize integrations** — for each integration in the catalogue, complete the OAuth/API authorization flow to move from `AUTHENTICATION_REQUIRED` to `AUTHORIZED`
3. **Register projects** — use the Project Binding API to register RADARSite, RADARMe, dUMb, RADARMatrix and other projects
4. **Assign integrations to projects** — use the Integration Gateway `assign()` to grant project-scoped access
5. **Provision infrastructure** — Cloudflare D1/R2/Vectorize, Queues, Durable Objects for production deployment

## Files Added

- `apps/mcp-server/src/runtime/master-intelligence.cjs` (new)
- `apps/mcp-server/src/runtime/integration-gateway.cjs` (new)
- `apps/mcp-server/src/runtime/project-binding.cjs` (new)
- `apps/mcp-server/src/runtime/model-router.cjs` (new)
- `tests/master-intelligence.test.mjs` (new)
- `tests/integration-gateway.test.mjs` (new)
- `tests/project-binding.test.mjs` (new)
- `tests/model-router.test.mjs` (new)
- `docs/CORE-ARCHITECTURE.md` (this file)

## Files Modified

- `apps/mcp-server/src/runtime/agent-loop.cjs` — added `correlationId` field to task model
- `tests/test-runner.mjs` — registered 4 new test suites
