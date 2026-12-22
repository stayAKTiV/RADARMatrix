# RADARMatrix Google Access and same-origin API

## Target request path

The browser uses one protected origin:

`https://matrix.radarcharts.net`

Cloudflare Access authenticates the founder with Google. The Worker route
`matrix.radarcharts.net/api/*` forwards API requests to the existing Render
API service. Cloudflare Access adds `CF-Access-Jwt-Assertion` to the Worker
origin request; the Worker forwards that signed assertion to the API. The API
verifies the JWT signature, issuer, application audience, expiry and exact
founder email before serving protected routes.

No browser-supplied email header is trusted. No TOTP secret or second login
cookie is required.

## Render API environment

Set these variables on the existing `radarmatrix-api` Render service:

| Variable | Value |
| --- | --- |
| `CF_ACCESS_TEAM_DOMAIN` | `https://white-mouse-ae4f.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | `15a022568fabe54f423f5d59052d842932aedfa7e11610811e39737dd2fc23d3` |
| `CF_ACCESS_ALLOWED_EMAIL` | `mailradarcharts@gmail.com` |
| `RADARMATRIX_ALLOWED_ORIGINS` | `https://matrix.radarcharts.net` |

The team domain and audience above are read from the live Cloudflare Zero Trust
organization and the existing RADARMatrix Control Centre Access application.
Do not replace them with guessed values.

The API's public `/api/health` endpoint is a minimal Render liveness check.
`/api/auth/status` reports whether Access verification is configured and
whether the current request carries a valid founder assertion. All other
`/api/*` routes require a verified assertion.

## Cloudflare Worker

Deploy `infra/cloudflare/matrix-api-proxy/worker.mjs` as
`radarmatrix-api-proxy` and bind the route:

`matrix.radarcharts.net/api/*`

Keep the existing Access application and its Google-only exact-email policy
on `matrix.radarcharts.net`. The Worker must remain behind that Access
application. Do not add a public bypass policy.

The Worker forwards only `/api/*` to
`https://radarmatrix-api.onrender.com`, forwards the Cloudflare JWT assertion,
and disables caching. It has no secrets or arbitrary upstream configuration.

## Render frontend

The `radarmatrix` frontend service should build the current
`apps/matrix-console` application with `VITE_API_BASE` empty so the console
uses same-origin `/api` requests. Its branch must be aligned with the verified
release branch before deployment.

## Release sequence

1. Merge this change only after the GitHub checks pass.
2. Set the API environment variables above and deploy the matching API commit.
3. Deploy the Worker and route while the existing Access application remains
   active.
4. Set the frontend `VITE_API_BASE` to an empty value and deploy the matching
   frontend commit.
5. Verify Google sign-in, `/api/auth/status`, protected `/api/agents`, and
   unauthenticated rejection from a clean browser session.

Do not remove the existing Access policy or expose the Render API hostname
directly as an unauthenticated browser API.
