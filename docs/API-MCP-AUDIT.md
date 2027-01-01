# API and MCP Audit

Audit date: 2027-01-01. Scope: `apps/matrix-api/`, `apps/mcp-server/src/`, OAuth/MCP tests, and the new v1/shared-brain contracts.

## REST endpoint inventory

### Existing compatibility surface

- Authentication: `/api/auth/status`, `/api/auth/login`, `/api/auth/logout`.
- Health: `/api/health`, `/api/status`, `/api/intelligence/health`, `/mcp/health`.
- Console data: `/api/agents`, `/api/skills`, `/api/knowledge`, `/api/queue`, `/api/connections`, `/api/models/*`.
- Chat/memory: `/api/chat`, `/api/memory`, `/api/intelligence/execute`, `/api/intelligence/history`, `/api/intelligence/status/:id`.
- Workspace/IDE: `/api/workspace/*`, `/api/extensions/*`.
- Integrations/Composio: `/api/composio/*`, `/api/integrations*`, `/webhooks/composio`.
- Execution/approvals: `/api/intelligence/*`, `/api/tools/*`.
- Shorts and archive routes remain unchanged.

### New v1 surface

The complete v1 route table is in [API-V1.md](API-V1.md). Every v1 request requires a verified principal, authorized workspace, request ID, and mutation idempotency. The surface also includes provider health, explicit execution-manifest state, and founder-only API-client registration/rotation/revocation. Existing endpoints are preserved during migration.

## MCP tool inventory

The registry contains 24 tools: the original ten plus fourteen shared-brain additions.

| Tool | Role | Write | Handler state |
|---|---|---:|---|
| `radar.search` | viewer | no | Real repository/memory search; legacy response shape preserved |
| `radar.recall` | viewer | no | Real governed memory/decision recall |
| `radar.get_context` | viewer | no | Real workspace feature/context state |
| `radar.get_project` | viewer | no | Workspace project lookup or `PROJECT_NOT_FOUND` |
| `radar.get_entity` | viewer | no | Project entity lookup or explicit not-found |
| `radar.list_agents` | viewer | no | Canonical plan-only directory |
| `radar.plan_task` | viewer | no | Deterministic plan-only route |
| `radar.remember` | contributor | yes | Governed memory write or `MEMORY_UNAVAILABLE` |
| `radar.record_decision` | editor | yes | Governed decision write or `MEMORY_UNAVAILABLE` |
| `radar.browser_automation` | editor | yes | Approval-gated contract; no direct browser execution |
| `radar.brain_status` | viewer | no | Shared status aggregation |
| `radar.list_projects` | viewer | no | Workspace project list |
| `radar.search_project` | viewer | no | Project-scoped search |
| `radar.get_agent` | viewer | no | Agent profile lookup |
| `radar.dispatch_task` | contributor | yes | Durable enqueue; never claims execution |
| `radar.get_task` | viewer | no | Workspace task lookup |
| `radar.cancel_task` | editor | yes | Workspace task cancellation |
| `radar.memory_search` | viewer | no | Governed memory search |
| `radar.list_approvals` | admin | no | Founder approval queue only |
| `radar.get_approval` | admin | no | Founder approval record only |
| `radar.request_approval` | contributor | yes | Approval request for an existing task |
| `radar.list_integrations` | viewer | no | Integration metadata and truthful states |
| `radar.check_integration` | viewer | no | Live check or explicit `UNKNOWN` |
| `radar.list_channel_capabilities` | viewer | no | Registered channel capabilities |

Every tool has an input schema, output object schema, permission declaration, gateway audit path, and automated contract coverage. Unsupported backends return explicit errors rather than fabricated records.

## OAuth and protocol verification

Implemented and locally tested:

- Protected-resource and authorization-server discovery.
- Authorization Code + PKCE S256.
- Registered client/redirect/workspace/scope checks.
- Founder consent.
- Access-token expiry and audience checks in the production chain.
- Refresh rotation and revocation.
- Origin allowlists and per-process rate limiting.

Installed SDK: `@modelcontextprotocol/sdk` 1.32.3.

SDK-supported protocol revisions reported by the installed package:

- `2025-11-25`
- `2025-06-18`
- `2025-03-26`
- `2024-11-05`
- `2024-10-07`

The requested `2026-07-28` revision is **not supported by this SDK installation**. The new negotiation guard rejects it explicitly with `400 -32602`; missing/legacy initialization continues through the SDK’s existing negotiation behavior. Supporting 2026-07-28 requires an SDK/spec upgrade and a new protocol acceptance suite. This is **BLOCKED**, not claimed compatible.

## Authentication and authorization readiness

- Founder session/API-key/Cloudflare Access composition is present.
- Registered API clients use hashed keys, fixed workspace scopes, expiry/revocation checks, rotation, and audit records; raw keys are returned only once. Their registry workspace, scopes, allowed tools, and project restrictions are enforced by v1 routes; admin-only capabilities remain founder-only. MCP task dispatch derives the actor from the authenticated caller and discards client-supplied tool grants.
- Founder session, founder API-key, and Cloudflare Access principals receive server-derived admin authority. v1 routes enforce canonical role and scope requirements, and legacy `/api/chat` no longer has an anonymous fallback.
- Provider health distinguishes catalogue/configuration state from live invocation, and the execution manifest denies execution without explicit capability and tool grants.
- Production token verification and membership checks have negative tests.
- Workspace isolation is enforced in gateway, brain, conversation, task, and v1 paths.
- External agents do not receive founder approval-decision capability.
- Production multi-instance OAuth/grant/approval/rate-limit storage remains unverified.

## External client readiness

- Loopback MCP/OAuth clients: verified locally.
- Production `https://matrix.remradar.com/mcp`: NOT VERIFIED.
- ChatGPT connected-app authorization: NOT VERIFIED; ChatGPT credentials are not assumed to be Matrix credentials.
- Public anonymous registration/access: not enabled by this branch.
- Live external client onboarding: founder action required.
