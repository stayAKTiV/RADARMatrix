# RADARMatrix founder authentication

RADARMatrix uses separate credentials for the browser Console and machine clients.

## Browser Console

- Admin passcode is verified by the API service using a scrypt hash.
- Successful login creates an eight-hour `Secure; HttpOnly; SameSite=Lax` session cookie.
- The browser never receives the permanent API key.
- Login is rate-limited per client address.
- The Console lock button revokes the current browser cookie.

## Machine API clients

Send the API key as:

```http
Authorization: Bearer remRADARbyREMsince2019_<random-secret>
```

The service stores only the SHA-256 digest in `RADARMATRIX_API_KEY_SHA256`. The key label is for operator reference only; it is not the secret.

## Required service environment

For a phone-friendly setup, set these directly in the Render `radarmatrix-api` service environment (never in GitHub or Vite build-time variables):

- `RADARMATRIX_ADMIN_PASSCODE`: a fresh private admin passcode of at least 16 characters. The API derives a scrypt verifier at startup and removes the raw value from its Node process environment.
- `RADARMATRIX_SESSION_SECRET`: a random secret of at least 32 characters used to sign browser sessions.
- `RADARMATRIX_API_KEY`: the machine key, using the prefix `remRADARbyREMsince2019_` followed by a long random suffix. The API derives its SHA-256 verifier at startup and removes the raw value from its Node process environment.
- `RADARMATRIX_OWNER_EMAIL`: optional owner identity metadata; this does not authenticate a caller.

You can instead use `RADARMATRIX_ADMIN_PASSCODE_HASH` and `RADARMATRIX_API_KEY_SHA256` if you generated verifiers locally with `scripts/generate-founder-auth-secrets.mjs`. In either case, store the plaintext API key in the external client/password manager so you can configure the client; the server does not return it. Do not commit or share plaintext credentials. Do not reuse any passcode phrase previously posted in a chat or shared document.

After environment changes, restart/redeploy the API service for the new credentials to take effect. To revoke the machine key, replace `RADARMATRIX_API_KEY_SHA256` with a digest for a new key (or remove it), then restart the API service. This initial environment-backed implementation does not provide instant in-dashboard key revocation; that requires a persistent key registry and a protected management workflow.

## Console security status

After login, open **Connections** from the System section. The **Security & Access** panel reports:

- whether the browser session is active and when it expires;
- whether the admin passcode verifier is configured;
- whether the machine API key is configured;
- whether owner email metadata is configured.

Secret values are never displayed.

## Cloudflare deployment shape

Keep Cloudflare as the edge layer for DNS, TLS, and the existing API proxy routes. The current Node API runtime remains hosted on Render behind Cloudflare; this change does not migrate the runtime to Workers and does not introduce a Vercel dependency.

## MCP status

This change secures the existing Matrix REST API with the bearer key. It does not claim that a production MCP endpoint is ready: the separate MCP transport must be reviewed and integrated with the same authenticator before external MCP clients can connect.
