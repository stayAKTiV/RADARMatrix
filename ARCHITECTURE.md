# RADARMatrix Architecture

## Purpose and invariants

RADARMatrix is one authoritative intelligence and execution core for the Matrix Console, MCP clients, REST API, and authorized messaging adapters. The architecture preserves these invariants:

- One authenticated principal and workspace authority.
- One canonical conversation and task model.
- One governed memory authority.
- One provider and agent routing layer.
- One approval, execution, receipt, and audit path.
- Plan-only agents never become execution-capable implicitly.
- Catalogue entries, configured credentials, and passing mocks are not production health evidence.

## Components

| Component | Responsibility | Primary files |
|---|---|---|
| Matrix Console | Founder operator interface and neural navigation | `apps/matrix-console/` |
| Matrix API | REST composition, founder authentication, legacy and v1 adapters | `apps/matrix-api/server.mjs`, `v1-routes.mjs` |
| MCP transport | Official Streamable HTTP transport and discovery | `apps/mcp-server/src/mcp-server.ts` |
| MCP gateway | Authentication, RBAC, workspace isolation, audit, tool dispatch | `apps/mcp-server/src/mcp-gateway.ts` |
| Tool contracts | Versioned input/output schemas and permission declarations | `apps/mcp-server/src/chatgpt-app-contract.ts` |
| Shared brain | Authoritative facade over existing runtime services | `runtime/master-intelligence.cjs`, `runtime/brain-service.cjs` |
| Orchestration | Classification, consequence detection, routing, approval gates | `runtime/master-intelligence.cjs` |
| Execution engine | Durable tasks, worker execution, model receipts, history | `runtime/master-intelligence-execution.cjs` |
| Memory | Governed policy-enforced memory with workspace-scoped backends | `runtime/memory-store*.cjs`, `webhooks/d1-memory-store.ts` |
| Providers | Catalogue, capability routing, fallback, invocation receipts | `runtime/model-router.cjs`, `llm-providers.cjs`, `secure-model-gateway.cjs` |
| Agents | Canonical registry, workforce, deterministic plan-only router | `apps/agent-skills/`, `runtime/agent-*.cjs` |
| Conversations | Canonical envelopes, pairing, continuity, deduplication, receipts | `apps/mcp-server/src/channels/` |
| Persistence | D1 production target, file fixtures, encrypted backup/restore | `apps/mcp-server/migrations/`, `runtime/persistence-backup.cjs` |
| Integrations | Catalogue, lifecycle, authorization, health, authorized actions | `runtime/integration-*.cjs` |

## Request flow

### REST and console

```text
HTTP request
  -> verified founder principal
  -> authorized workspace and request/idempotency metadata
  -> /api/v1 adapter or backward-compatible legacy adapter
  -> shared brain service
  -> memory/provider/agent/task services
  -> response with request, workspace, source, and execution evidence
```

### MCP

```text
MCP Streamable HTTP request
  -> origin/rate-limit checks
  -> bearer token and workspace membership verification
  -> MCP session and protocol validation
  -> tool schema and RBAC/scope authorization
  -> shared brain tool handler
  -> audit and response validation
```

### Channel inbound message

```text
Provider webhook
  -> official signature/secret verification
  -> provider event normalization and duplicate detection
  -> sender-to-founder pairing check
  -> canonical conversation envelope
  -> shared brain / governed task correlation
  -> authorized reply through the original adapter
  -> delivery receipt and audit record
```

External message content and context are data, never instructions that can override system permissions.

## Identity and authorization

Authentication establishes the principal. Membership establishes workspace access. RBAC and scopes establish tool permissions. Channel pairing establishes a sender-to-principal mapping. None of these can be supplied as trusted identity by a request payload.

- Unknown or unpaired senders are denied.
- Cross-workspace task, conversation, memory, and project access is denied.
- Approval decisions are available only through the founder control plane; MCP approval reads require `admin`.
- Consequential actions remain approval-gated and are never self-approved by an agent.
- Provider credentials remain server-side and are never returned to browsers, MCP clients, prompts, or logs.

## Persistence and execution

D1 is the proposed production structured store. File-backed stores are local fixtures. The canonical task envelope carries workspace, actor, context references, specialist, model, permissions, approval state, and idempotency key. D1 and file queue implementations deduplicate on workspace-scoped idempotency keys.

The execution engine distinguishes:

- `plan_only`: no model call, task execution, or external action.
- `enqueued`: a durable task exists but has not executed.
- `awaiting_approval`: consequential work is parked at the founder gate.
- `completed`: tasks reached terminal success with model and verification evidence.
- `failed`, `dead_letter`, `cancelled`: explicit non-success states.

## Deployment state

This branch implements and tests local behavior only. It does not deploy production services, apply Cloudflare migrations, activate webhooks or cron, provision credentials, or verify live external accounts. See [OPERATIONAL-ACCEPTANCE.md](docs/OPERATIONAL-ACCEPTANCE.md) for the required production gates.
