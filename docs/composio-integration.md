# RADARMatrix x Composio Integration

Founder-operated integration. RADARMatrix is not a public SaaS product: every
path below keeps founder authentication, approval gates and fail-closed
defaults intact.

## Components

1. **MCP interface (tool discovery + execution)**

   - Endpoint: `POST https://radarmatrix-api.onrender.com/mcp` (MCP Streamable HTTP transport)
   - Health: `GET /mcp/health`, `GET /api/health`
   - Auth: Bearer token — the founder machine API key (`RADARMATRIX_API_KEY`) or OAuth (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`).
   - Tools come from the existing gateway TOOL_REGISTRY (health/status, project and workspace discovery, task submission, agent execution, execution status/results, approvals, GitHub operations, events, audit/history). Founder-only operations require the admin role and are never exposed anonymously.

2. **Composio V3 event receiver (event ingestion)**

   - Endpoint: `POST https://radarmatrix-api.onrender.com/webhooks/composio`
   - Implementation: apps/matrix-api/composio-webhook-routes.mjs wired into apps/matrix-api/server.mjs; uses the existing webhook gateway
     (apps/mcp-server/src/runtime/webhooks/): verification -> normalization -> validation -> dedup -> durable record -> routing/REVIEW -> acknowledge.
   - Signature: official Composio scheme (Standard Webhooks). Headers
     `webhook-id`, `webhook-timestamp`, `webhook-signature`; base64
     HMAC-SHA256 over `{id}.{timestamp}.{rawBody}`; `whsec_` prefix is
     storage-only; constant-time comparison; 5-minute timestamp tolerance.
   - Events: `composio.trigger.message`, `composio.connected_account.expired`.
     Unknown event types route to REVIEW. Consequential actions keep their
     approval gates.
   - Fail closed: without `COMPOSIO_WEBHOOK_SECRET` the endpoint returns 503
     for every delivery and never processes an unsigned event. Signature
     failures return 401. Duplicate deliveries return 200 with
     `duplicate: true` and the original event id.
   - Secrets: `COMPOSIO_WEBHOOK_SECRET` (webhook signing secret) and
     `COMPOSIO_API_KEY` (Project API key) are different credentials. Both stay
     server-side; neither is ever logged or returned.

## Required Render environment variables (service: radarmatrix-api)

| Variable | Required | Purpose |
| --- | --- | --- |
| `COMPOSIO_WEBHOOK_SECRET` | yes for webhook ingestion | Signing secret from the Composio webhook subscription. Without it the endpoint fails closed (503). |
| `RADARMATRIX_WEBHOOK_STORE_DIR` | no | Overrides the webhook store directory (default `<repo>/.runtime/webhooks/composio`). |
| `COMPOSIO_API_KEY` | already set | Composio Project API key (server-side tool calls, distinct from the webhook secret). |

Storage note: the Render free plan has an ephemeral filesystem, so the
file-backed idempotency/inbox/audit stores survive restarts of the process but
not instance redeploys. Attach a Render disk mounted at the store directory,
or wire the existing D1-backed adapters (d1-event-store.ts) behind a durable
binding, before relying on replay protection across deploys.

## Composio registration (founder actions)

1. **Custom MCP server** (tool discovery): open
   https://dashboard.composio.dev/~/org/connect/apps?add-custom-mcp=true and
   add a custom MCP server with:
   - URL: `https://radarmatrix-api.onrender.com/mcp`
   - Transport: Streamable HTTP
   - Auth: header `Authorization: Bearer <RADARMATRIX_API_KEY>`
   Then run a tool-discovery test from the Composio dashboard; `tools/list`
   should return the RADARMatrix tool registry.

2. **Webhook subscription (V3)** — create with the Project API key:

   ```bash
   curl -X POST https://backend.composio.dev/api/v3.1/webhook_subscriptions \
     -H "X-API-KEY: $COMPOSIO_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "webhook_url": "https://radarmatrix-api.onrender.com/webhooks/composio",
       "enabled_events": ["composio.trigger.message", "composio.connected_account.expired"]
     }'
   ```

   Store the returned subscription signing secret as
   `COMPOSIO_WEBHOOK_SECRET` on the Render service (dashboard → radarmatrix-api
   → Environment), then trigger a test event and confirm a 202 REVIEW
   response.

## Tests

`npm run test:webhook-security` runs `webhook-verification`,
`webhook-gateway` and `composio-webhook` suites: signature valid/invalid/
missing/stale, `whsec_` prefix handling, tampered-body rejection,
normalization of both V3 event types, durable duplicate rejection, REVIEW
routing and fail-closed behavior without the secret.
