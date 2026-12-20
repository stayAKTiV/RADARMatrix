# RADARMatrix Render API, Authenticator and Viewport Setup

## Render service

Keep the existing `radarmatrix` Web Service and its current Git branch. Do not create a second console service.

- Build command: `npm install --prefix apps/matrix-console --no-audit --no-fund && npm run build:matrix-console`
- Start command: `node apps/matrix-api/server.mjs`
- Health check path: `/api/health`
- The API server serves the compiled console from `apps/matrix-console/dist` and handles `/api/*` on the same origin.

The previous static-only `serve --single` command does not start the API and must be replaced before this build is activated.

## Google Authenticator (TOTP)

This is Google Authenticator-compatible time-based one-time password (TOTP), not Google OAuth sign-in and not Cloudflare Access.

Set these Render environment variables as **secret** values:

- `RADARMATRIX_TOTP_SECRET`: a Base32-encoded random secret of at least 160 bits (20 random bytes).
- `RADARMATRIX_SESSION_SECRET`: at least 32 random bytes, encoded as hex or Base64URL.

Never commit either value, put it in Vite variables, send it to the browser, or include it in logs.

To enrol Google Authenticator:

1. In Render Dashboard, open the `radarmatrix` service → Environment.
2. Reveal and copy `RADARMATRIX_TOTP_SECRET` privately.
3. In Google Authenticator, choose **Add a code → Enter a setup key**.
4. Account name: `RADARMatrix`; key: the copied Base32 value; type: **Time based**.
5. Save the entry. The app will generate a new six-digit code every 30 seconds.
6. Enter the current code on the RADARMatrix login screen.

The API validates codes server-side with a ±1 time-step tolerance, limits repeated failed attempts, and issues a signed, HttpOnly, Secure (on HTTPS), SameSite=Strict session cookie for 12 hours. The TOTP seed and session-signing secret remain server-side.

## API access boundary

- `GET /api/health` and `GET /api/auth/status` are public bootstrap/health routes.
- `POST /api/auth/login` and `POST /api/auth/logout` are the only unauthenticated auth actions.
- All other `/api/*` routes require a valid signed session.
- The UI does not load the Matrix console until the session check succeeds.
- Cloudflare Access remains bypassed as requested; do not add a founder-only Cloudflare Access policy.

## Fixed viewport and input behaviour

The console uses a fixed small-viewport frame (`100svh`), prevents document-level scrolling, and confines scrolling to module panels. Inputs use at least 16px text to avoid iOS Safari's automatic focus zoom. The viewport meta tag intentionally does not disable pinch zoom for accessibility.

## Verification checklist

- [ ] Set both Render secrets.
- [ ] Change the existing Render Start Command to `node apps/matrix-api/server.mjs`.
- [ ] Deploy the reviewed branch.
- [ ] Confirm `GET /api/health` returns 200.
- [ ] Confirm unauthenticated `GET /api/agents` returns 401.
- [ ] Enrol Google Authenticator and confirm login sets a session cookie.
- [ ] Confirm authenticated `GET /api/agents`, `/api/skills`, `/api/queue`, and `/api/connections` return 200.
- [ ] Confirm chat reports a real provider response or a truthful provider failure.
- [ ] Check iPhone Safari: focus a text field, type, open/close panels, and verify the viewport does not auto-zoom or page-scroll.
