# RADARMatrix authentication and Cloudflare API proxy

> Superseded: the founder passcode + bearer API key design in
> [FOUNDER-AUTHENTICATION.md](./FOUNDER-AUTHENTICATION.md) replaces the previous
> Google / Cloudflare Access login flow.

## Target request path

The browser uses the private Console origin:

`https://matrix.radarcharts.net`

Cloudflare remains the edge layer for DNS, TLS and the existing
`matrix.radarcharts.net/api/*` proxy route. The Worker forwards API requests
to the existing Render API service. The API verifies the Console's HttpOnly
founder session cookie or a machine client's bearer API key.

Cloudflare Access Google login is no longer the Console authentication
mechanism. Do not rely on the old `CF_ACCESS_*` environment variables for the
new founder-auth flow.

## Render API environment

See `FOUNDER-AUTHENTICATION.md` for the required secret variables:

- `RADARMATRIX_ADMIN_PASSCODE` (or `RADARMATRIX_ADMIN_PASSCODE_HASH`)
- `RADARMATRIX_SESSION_SECRET`
- `RADARMATRIX_API_KEY` (or `RADARMATRIX_API_KEY_SHA256`)
- optional `RADARMATRIX_OWNER_EMAIL`

Keep `RADARMATRIX_ALLOWED_ORIGINS` restricted to the actual Console origins.
The API's public `/api/health` and `/api/auth/status` endpoints expose only
minimal liveness and authentication readiness metadata.

## Cloudflare Worker

Keep the existing Worker proxy route and upstream target. It should forward
the request's `Cookie` and `Authorization` headers unchanged to the API,
disable caching for `/api/*`, and avoid logging credential headers.

The Worker must not add a public bypass or expose secrets in client-side
configuration. The Render API hostname should not be treated as a trusted
origin merely because the browser normally uses the Cloudflare hostname.

## Release sequence

1. Merge the founder-auth change only after the recovery dependency and CI pass.
2. Configure the new API secret environment variables on the Render API service.
3. Deploy the matching API commit.
4. Verify passcode login, secure cookie issuance, API-key acceptance, and
   rejection of unauthenticated protected API requests.
5. Verify the Cloudflare Worker forwards cookies and authorization headers
   without caching or logging them.
6. Deploy the matching Console build and confirm **System → Connections →
   Security & Access** reports the actual configured state.

Do not remove or change production Cloudflare routes until the new request
path has been verified end to end.
