# Founder-managed API Clients

## Registry contract

`apps/mcp-server/src/runtime/api-client-registry.cjs` manages external AI/API clients. Each record contains:

- client ID and name;
- identity type;
- authorized workspace;
- approved scopes and allowed tools;
- project restrictions;
- creation, last-used, expiry, and revocation timestamps.

Raw API keys are generated with `randomBytes` and returned exactly once at registration or rotation. Only SHA-256 key hashes are persisted. List/get responses never include raw keys or key hashes. Rotation replaces the hash; revocation immediately rejects the key. Authentication updates `lastUsedAt` and writes an audit event without recording the key.

## Founder-only management

The following routes are available only to a founder principal, never to an `api-client` principal:

- `GET|POST /api/v1/clients`
- `GET /api/v1/clients/:id`
- `POST /api/v1/clients/:id/rotate`
- `POST /api/v1/clients/:id/revoke`

Mutations require the normal v1 idempotency key. A registration/rotation response contains `rawKey` once; subsequent list/get responses do not.

## External client requests

An external client presents its key as a bearer token. Its registry workspace becomes the principal workspace. A different `x-workspace-id` receives `403 WORKSPACE_FORBIDDEN`. The v1 route boundary enforces the registry's scopes, allowed tools, and project restrictions; for example, chat/conversation routes require the explicit `radar.chat` grant and read scope, provider-health invocation requires its write grant, and project-bearing requests are limited to the registered project list (an empty list means workspace-wide). External clients cannot manage other clients, use admin-only capabilities, or auto-pair a Matrix founder channel; they must use an explicitly paired channel for conversation ingestion.

OAuth remains the preferred mechanism for supported MCP clients. API keys are a least-privilege fallback, not a replacement for founder authentication or approval controls.

## Verification

`tests/provider-and-clients.test.mjs` verifies key hashing, workspace isolation, rotation, revocation, audit events, and absence of raw keys/hashes from list output. `tests/v1-routes.test.mjs` verifies founder-only management and API-client workspace scoping.
