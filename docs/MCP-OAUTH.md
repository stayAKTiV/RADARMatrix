# RADARMatrix MCP and OAuth configuration

## Status

The MCP transport and OAuth authorization-code flow are implemented and tested on loopback HTTP with the official MCP TypeScript SDK. They are not deployed or verified at `https://matrix.remradar.com/mcp` by this change. Production activation requires founder approval and live verification.

## Protocol compatibility and shared brain

The installed `@modelcontextprotocol/sdk` is 1.32.3. Its supported protocol revisions are `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and `2024-10-07`. The requested `2026-07-28` revision is not supported by this installation and is explicitly rejected with `400 -32602`; this is a blocker requiring an SDK/spec upgrade and new acceptance tests. Initialization without a revision retains the SDK’s legacy negotiation behavior.

MCP tool execution now delegates to the same shared brain service used by the REST adapters. The registry contains 24 tools, including workspace-scoped project, agent, task, memory, approval, integration, and channel-capability contracts. Approval reads require `admin`; no external approval-decision tool was added.

## Environment

Use the platform secret manager for private values. Do not commit keys, tokens, passwords, or client secrets.

| Variable | Purpose |
| --- | --- |
| `RADARMATRIX_RUNTIME_MODE` | Exactly `production` for the production identity chain. `development` and `test` are fixture modes. |
| `RADARMATRIX_PUBLIC_URL` | Public service origin, for example `https://matrix.remradar.com`. |
| `RADARMATRIX_OAUTH_ISSUER` | OAuth issuer identifier, for example `https://matrix.remradar.com/oauth`. `RADARMATRIX_TOKEN_ISSUER` is accepted as a backward-compatible alias. |
| `RADARMATRIX_MCP_RESOURCE_URL` | MCP resource identifier, for example `https://matrix.remradar.com/mcp`. |
| `RADARMATRIX_AUDIENCE` | Exact audience expected in access tokens. |
| `RADARMATRIX_AUTH_PRIVATE_KEY` | Ed25519 private key used only by the OAuth token issuer; store as a secret. |
| `RADARMATRIX_AUTH_PUBLIC_KEY` | Ed25519 public key used by resource servers to verify tokens. |
| `RADARMATRIX_MEMBERSHIP_FILE` | Durable explicit agent/workspace/role membership record. |
| `RADARMATRIX_OAUTH_STORE_FILE` | Durable OAuth authorization, grant, refresh-hash, and revocation state. |
| `RADARMATRIX_OAUTH_CLIENTS` | JSON array of registered public clients; see the example below. |
| `RADARMATRIX_WORKSPACE_ID` | Optional default workspace. Production requests otherwise require `x-workspace-id`. |
| `CF_ACCESS_TEAM_DOMAIN` | Founder Cloudflare Access team domain. |
| `CF_ACCESS_AUD` | Cloudflare Access application audience tag. |
| `CF_ACCESS_ALLOWED_EMAIL` | Founder email allowed to approve connections. |
| `RADARMATRIX_ALLOWED_ORIGINS` | Comma-separated fallback browser origins for non-MCP API CORS and MCP when the MCP-specific variable is unset. |
| `RADARMATRIX_MCP_ALLOWED_ORIGINS` | Explicit MCP browser origin allowlist. Unlisted origins receive `403`; wildcard CORS is not enabled. Defaults to the two Matrix production origins. |
| `RADARMATRIX_TRUST_PROXY` | Set only to `true` when a trusted proxy supplies `x-forwarded-for` for MCP rate-limit keys. |

Example public-client configuration (replace every placeholder; do not put a client secret in this file):

```json
[
  {
    "client_id": "CLIENT_ID_PLACEHOLDER",
    "client_name": "AGENT_CLIENT_NAME_PLACEHOLDER",
    "redirect_uris": ["https://client.example.test/callback"],
    "agent_id": "agent_identity_placeholder",
    "workspace_id": "workspace_id_placeholder",
    "scopes": ["radar.read"]
  }
]
```

The agent identity must already have an explicit membership record with a known role. A client cannot choose an arbitrary workspace or agent at authorization time.

## Routes

- `POST /mcp` — official MCP Streamable HTTP transport.
- `GET /mcp/health` — runtime and transport health.
- `GET /.well-known/oauth-protected-resource` — protected-resource metadata.
- `GET /.well-known/oauth-authorization-server` — authorization-server metadata.
- `GET /oauth/authorize` — founder-authenticated authorization request and consent page.
- `POST /oauth/approve` — founder approval or rejection with a consent token.
- `POST /oauth/token` — authorization-code + S256 PKCE exchange and refresh-token rotation.
- `POST /oauth/revoke` — access-token or refresh-token revocation for the registered client.

The metadata handlers also support the path-qualified well-known forms used by OAuth discovery clients.

## Agent connection

1. The MCP client discovers protected-resource metadata from the MCP resource.
2. It starts an authorization-code flow with S256 PKCE and the registered redirect URI.
3. The founder authenticates through Cloudflare Access and explicitly approves or rejects the requested client, agent identity, workspace, and scopes.
4. The client exchanges the single-use code and PKCE verifier at `/oauth/token`.
5. Subsequent MCP requests use `Authorization: Bearer ACCESS_TOKEN` and `x-workspace-id: WORKSPACE_ID` unless a default workspace is configured.
6. Refresh tokens rotate. Revocation is persisted and is also checked by the production gateway denylist.

Scopes are additional to, not a replacement for, membership and RBAC. Read tools require `radar.read`; write tools require `radar.write`; administrative tools require `radar.admin`.

## Verification

```bash
node --test tests/oauth-server.test.mjs tests/mcp-server.test.mjs tests/mcp-production.test.mjs
npm run typecheck
npm test
```

The tests use generated Ed25519 keys, temporary state files, fake founder identity injection, and loopback-only HTTP servers. They do not prove production deployment, Cloudflare routing, or a live external-client connection.

## Operational limits

The OAuth store is an atomic single-writer file implementation. A multi-instance production deployment needs a transactional shared store such as D1 before horizontal scaling. MCP and OAuth rate limits are bounded per-process fixed-window controls, not distributed quotas. An explicitly configured missing or corrupt revocation store fails closed. Founder approval, production deployment, credential changes, and live endpoint activation remain founder-controlled actions.
