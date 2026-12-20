# RADARMatrix authenticator and deployment contract

## Authentication

The Matrix API uses RFC 6238 TOTP (Google Authenticator-compatible), not Cloudflare Access and not Google OAuth. The server verifies six-digit codes and issues an eight-hour HttpOnly, Secure, SameSite=Strict session cookie. API routes fail closed until both server secrets are configured.

Required Render environment variables (set through the Render dashboard; never commit them):
- `RADARMATRIX_TOTP_SECRET`: Base32 secret, at least 80 bits. Add this same key to Google Authenticator using **Enter a setup key**.
- `RADARMATRIX_SESSION_SECRET`: independent random secret, at least 32 characters.
- `RADARMATRIX_SETUP_TOKEN`: one-time setup token used only to retrieve the provisioning URI from `GET /api/auth/enrollment` with the `x-radarmatrix-setup-token` header. Remove this variable after enrollment.

Generate secrets in a trusted local terminal, for example with `openssl rand -base64 32` (for the TOTP key, use a Base32 generator) and `openssl rand -hex 32` (session/setup secrets). Do not paste secret values into GitHub, source files, issues, or chat. The setup endpoint reveals the TOTP key only when the setup token matches.

The app is not safe to deploy until these values are configured and a successful login has been verified. The TOTP secret must remain stable across deployments. Do not store it only on Render's ephemeral filesystem.

## Render process

Build: `npm install --prefix apps/matrix-console --no-audit --no-fund && npm run build:matrix-console`
Start: `node apps/matrix-api/server.mjs`

The Node service serves the Vite build and the API from the same origin. SPA routes fall back to `index.html`; `/api/*` remains API-only. Static assets are public, but application data and model endpoints require an authenticated session.

## Safety and scope

TOTP login authenticates the RADARMatrix administrator. It does not grant GitHub, Gmail, Instagram, TikTok, LinkedIn, X, Spotify, Google Ads, or Cloudflare permissions. Each connector must use its own OAuth authorization and minimum required scopes. Destructive operations and external publication need explicit approval and audit records.
