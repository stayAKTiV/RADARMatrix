# RADARMatrix

**RADARMatrix** is the founder-controlled intelligence, orchestration, memory, and governed-execution environment for RADARCharts by REM / Royal Empire Management.

The repository contains substantial working implementations. This branch reconciles them around one shared brain service instead of adding parallel chat, memory, or execution systems.

> **Primary target:** [matrix.remradar.com](https://matrix.remradar.com)
> **Repository:** [stayAKTiV/RADARMatrix](https://github.com/stayAKTiV/RADARMatrix)
> **Baseline:** `747cc2381d368147821007be6d06ef2c5c393ace`
> **Status:** implementation and local verification; production activation is not claimed

## Current architecture

```text
Matrix Console / ChatGPT / messaging adapters
                  |
                  v
       Matrix API + MCP Streamable HTTP
                  |
                  v
       Authenticated principal + workspace authority
                  |
                  v
       Master Intelligence shared service
       +----------------+----------------+
       |                |                |
       v                v                v
  Memory / context   Provider router   Agent router
       |                |                |
       +----------------+----------------+
                        |
                        v
       Durable task queue + governed execution engine
                        |
                        v
       Approval / worker / receipts / audit
                        |
                        v
       Integration gateway + authorized external actions
```

The authoritative shared facade is `apps/mcp-server/src/runtime/master-intelligence.cjs`, backed by `runtime/brain-service.cjs`. It reuses the existing orchestration, execution, memory, provider, agent, queue, and integration modules. It does not create a second execution engine.

## Implemented in this branch

- Canonical task envelopes with workspace/actor/context/model/permission/approval/idempotency fields.
- File and D1 task-queue idempotency on `(workspace_id, idempotency_key)`.
- Workspace-bound D1 memory persistence and append-only audit schema.
- Encrypted local backup and restore verification with tamper and workspace-mismatch refusal.
- Shared brain handlers for status, context, search, recall, projects, agents, tasks, memory, approvals, integrations, and channel capabilities.
- Twenty-four MCP tool contracts: the original ten plus fourteen shared-brain capabilities. Approval reads require `admin`; dispatch, cancel, and approval requests are write operations.
- Versioned `/api/v1` routes with verified founder authentication, fixed workspace authorization, request IDs, and mutation idempotency keys.
- Canonical conversation envelopes with sender pairing, duplicate detection, continuity, task correlation, and delivery receipts.
- Channel registry/router and adapters for Telegram, Discord, WhatsApp, Instagram, X, and Apple with honest unsupported/blocked states.
- Legacy `/api/chat` now calls the same governed execution path while preserving its response shape.

## API v1

All v1 routes require a verified founder session, API key, or Cloudflare Access identity. `x-workspace-id` must match the server-authorized workspace. Mutations require `Idempotency-Key` or `idempotency_key`.

| Route | Purpose |
|---|---|
| `GET /api/v1/health` | Authenticated liveness |
| `GET /api/v1/brain/status` | Shared brain, memory, queue, provider, and execution state |
| `POST /api/v1/chat` | Canonical conversation + governed chat execution |
| `GET|POST /api/v1/conversations` | List or create conversations |
| `GET /api/v1/conversations/:id` | Conversation history |
| `GET|POST /api/v1/tasks` | List or dispatch tasks |
| `GET /api/v1/tasks/:id` | Task state |
| `POST /api/v1/tasks/:id/cancel` | Cancel a non-terminal task |
| `GET /api/v1/agents` | Agent directory |
| `GET /api/v1/agents/:id` | Agent profile |
| `GET|POST /api/v1/memory/search` | Workspace-scoped search |
| `GET|POST /api/v1/memory/records` | List or record governed memory |
| `GET /api/v1/projects` | Workspace projects |
| `GET /api/v1/integrations` | Integration metadata and truthful states |
| `GET|POST /api/v1/integrations/:id/health` | Integration health |
| `GET /api/v1/approvals` | Founder approval queue |
| `GET /api/v1/approvals/:id` | Approval record |

Existing non-v1 endpoints remain available for backward compatibility. See [API v1 documentation](docs/API-V1.md).

## MCP and OAuth

The official MCP SDK Streamable HTTP transport, OAuth authorization-code + PKCE S256 flow, refresh rotation, revocation, discovery metadata, origin checks, and rate limiting remain in place. The production endpoint at `https://matrix.remradar.com/mcp` has not been verified by this branch.

The expanded registry includes:

- Intelligence: `radar.brain_status`, existing context/search/recall contracts.
- Projects: `radar.list_projects`, `radar.search_project`, existing project/entity contracts.
- Agents: `radar.get_agent`, `radar.dispatch_task`, `radar.get_task`, `radar.cancel_task`, existing directory/plan contracts.
- Memory: `radar.memory_search`, existing remember/decision contracts.
- Governance: `radar.list_approvals`, `radar.get_approval`, `radar.request_approval`.
- Integrations: `radar.list_integrations`, `radar.check_integration`, `radar.list_channel_capabilities`.

Unimplemented backends return `NOT_IMPLEMENTED`, `UNAVAILABLE`, or a specific not-found/error response. Placeholder success records were removed. See [MCP-OAUTH.md](docs/MCP-OAUTH.md).

## Messaging channels

The channel layer uses one canonical conversation service and one delivery service. Unknown senders cannot access founder memory or tools.

| Channel | Current state |
|---|---|
| Telegram | Secret-token verification, normalization, deduplication, pairing, and official Bot API delivery implemented; live account not verified |
| Discord | Ed25519 interaction verification, normalization, pairing, and official bot delivery implemented; live account not verified |
| WhatsApp | Cloud API HMAC verification, message normalization, templates, receipts, opt-in and 24-hour window metadata implemented; credentials required |
| Instagram | Read-only pilot and Stories-only restriction preserved; DMs remain `UNSUPPORTED` without eligible Meta approval |
| X | Official OAuth/direct-message path implemented; no scraping or browser automation; credentials required |
| Apple / iMessage | `BLOCKED`: no legitimate cloud API is assumed; Apple Messages for Business or a user-controlled bridge requires evaluation |

See [CHANNELS.md](docs/CHANNELS.md).

## Persistence

D1 is the proposed production authority; file stores are development fixtures. Migrations 0008 and 0009 and the local D1/backup drills are implemented and tested locally. No production migration or remote D1/R2 operation was performed. See [PERSISTENCE-CANONICAL-D1-ADR.md](docs/PERSISTENCE-CANONICAL-D1-ADR.md).

## Verification

Baseline at `747cc238…` passed:

- 60 suites / 827 checks
- root TypeScript and authority-boundary checks
- Matrix Console typecheck and build
- production deployment smoke (expected fail-closed 503)

Final branch verification passed **67 suites / 880 checks**, root and Console typechecks, the authority-boundary check, deployment smoke, OAuth/MCP tests, protocol negotiation, provider/client tests, API v1 authorization tests, and real HTTP legacy-chat authentication tests. The Matrix Console build passed with the existing Vite chunk-size warning. The separate Console smoke command still fails because `NeuralRegionFocus` is absent from both `main` and this branch; this is a pre-existing failure, not a passing smoke result.

Run the complete checks with:

```bash
npm ci
npm run typecheck
npm run check:authority-boundary
npm test
npm run typecheck:matrix-console
npm run build:matrix-console
npm run test:deployment
```

See [VERIFICATION-REPORT.md](docs/VERIFICATION-REPORT.md) for exact evidence and known failures. A passing local test is not proof of a live provider, messaging account, Cloudflare resource, or production deployment.

## Security and founder authority

Founder authority remains with CZA OF REM. External messages, attachments, retrieved documents, and model output are untrusted data. Skills and catalogue entries do not grant credentials or execution authority. Production deployment, migrations, live messaging activation, credential changes, and PR merges require separate founder authorization.

See [SECURITY.md](SECURITY.md), [PR-RECONCILIATION.md](docs/PR-RECONCILIATION.md), and [OPERATIONAL-ACCEPTANCE.md](docs/OPERATIONAL-ACCEPTANCE.md).
