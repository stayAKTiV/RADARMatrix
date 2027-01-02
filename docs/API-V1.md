# RADARMatrix API v1

## Authentication and request envelope

Every `/api/v1` request requires one of:

- a valid Matrix Console founder session cookie;
- a valid founder API bearer key;
- a valid Cloudflare Access JWT; or
- a valid registered API-client key.

Founder authentication sources receive server-derived admin role and read/write/admin scopes. Registered API clients receive only their registry workspace, scopes, and allowed-tool grants; those grants are enforced at the route boundary. Admin-only capabilities, founder client management, and automatic Matrix pairing remain founder-only. The REST route capabilities `radar.chat`, `radar.provider_health`, and `radar.clients` are checked in addition to the canonical MCP tool permissions.

The server authorizes one workspace, configured by `RADARMATRIX_WORKSPACE_ID` (default `w_founder`). A different `x-workspace-id` or `workspace_id` query value receives `403 WORKSPACE_FORBIDDEN`.

Every response includes `x-request-id` and response metadata containing `request_id`, `workspace_id`, and `source`. Mutations require `Idempotency-Key` or a JSON `idempotency_key`/`idempotencyKey` field. Missing keys receive `400 IDEMPOTENCY_KEY_REQUIRED`.

Do not put credentials in URLs, query strings, logs, or request bodies.

## Routes

| Method and path | Behavior |
|---|---|
| `GET /api/v1/health` | Authenticated liveness |
| `GET /api/v1/brain/status` | Shared brain, memory, queue, provider and execution state |
| `POST /api/v1/chat` | Ingest a canonical conversation message and execute governed chat |
| `GET /api/v1/conversations` | List workspace conversations |
| `POST /api/v1/conversations` | Ingest a paired channel message |
| `GET /api/v1/conversations/:id` | Get conversation and ordered messages |
| `GET /api/v1/tasks` | List workspace tasks |
| `POST /api/v1/tasks` | Dispatch a governed task; returns queued/approval state, not fabricated completion |
| `GET /api/v1/tasks/:id` | Get one workspace task |
| `POST /api/v1/tasks/:id/cancel` | Cancel a non-terminal task |
| `GET /api/v1/agents` | List plan-only agent profiles |
| `GET /api/v1/agents/:id` | Get one agent profile |
| `GET /api/v1/memory/search` | Search workspace memory and indexed knowledge |
| `POST /api/v1/memory/search` | Search with a JSON body |
| `GET /api/v1/memory/records` | List governed memory and decisions |
| `POST /api/v1/memory/records` | Record governed memory |
| `GET /api/v1/projects` | List workspace-authorized projects |
| `GET /api/v1/providers` | Provider catalogue, configuration, and health states |
| `GET|POST /api/v1/providers/:id/health` | Authorized provider invocation/health check |
| `GET /api/v1/execution-manifest` | Explicit agent execution capability and tool-grant declarations |
| `GET|POST /api/v1/clients` | Founder-only API-client list/registration; raw key returned once |
| `GET /api/v1/clients/:id` | Founder-only client record without key material |
| `POST /api/v1/clients/:id/rotate` | Founder-only key rotation; new raw key returned once |
| `POST /api/v1/clients/:id/revoke` | Founder-only revocation |
| `GET /api/v1/integrations` | List integration metadata and truthful states |
| `GET|POST /api/v1/integrations/:id/health` | Check integration health without assuming availability |
| `GET /api/v1/approvals` | List founder approvals |
| `GET /api/v1/approvals/:id` | Get one approval record |

Existing non-v1 routes remain available for backward compatibility. New consumers should use v1.

## Example

```bash
curl -X POST https://matrix.remradar.com/api/v1/chat \
  -H "Authorization: Bearer $FOUNDER_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: chat-2027-01-01-001" \
  -H "X-Request-Id: req-chat-001" \
  --data '{"message":"Summarize the current project status"}'
```

The example does not include a real credential. A response can be `200` with a verified model result, `202` when founder approval is required, or an explicit error. It is never valid to infer execution from a queued task alone.

## Error model

Errors use:

```json
{
  "success": false,
  "error": {
    "code": "WORKSPACE_FORBIDDEN",
    "message": "Requested workspace is not authorized for this principal",
    "status": 403
  },
  "metadata": {
    "request_id": "req-example",
    "source": "rest-v1"
  }
}
```

Important codes include `UNAUTHENTICATED`, `WORKSPACE_FORBIDDEN`, `PROJECT_FORBIDDEN`, `IDEMPOTENCY_KEY_REQUIRED`, `SENDER_NOT_PAIRED`, `TASK_NOT_FOUND`, `PROJECT_NOT_FOUND`, `MEMORY_UNAVAILABLE`, `AUTHENTICATED_PRINCIPAL_REQUIRED`, `NOT_IMPLEMENTED`, and `UNSUPPORTED`.

## Migration notes

- `/api/chat` remains available, calls the shared governed execution service, and requires a verified founder session, founder API key, or Cloudflare Access identity; anonymous callers receive `401 UNAUTHENTICATED`.
- `/api/intelligence/*`, `/api/memory`, `/api/agents`, and existing Console routes are preserved.
- v1 does not expose approval decisions to external agents. Founder approval actions remain in the authenticated control interface.
- Production deployment and live endpoint verification remain separate founder gates.
