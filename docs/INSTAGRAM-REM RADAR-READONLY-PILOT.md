# RADARMatrix Instagram pilot — @remradar (read-only)

Status: **prepared on feat/instagram-remradar-readonly-pilot; not connected, not deployed, and not authorized yet.**

## Pilot boundary

- Workspace: w_remradar (confirm the production workspace identifier before wiring routes).
- Instagram handle allowlist: remradar.
- Mode: OBSERVE_ONLY.
- Initial permission: instagram_business_basic only.
- Mutations: disabled. No publishing, comments, likes, DMs, follows, unfollows, collaboration acceptance, or ad operations.
- Token handling: server-side only; the module requires an injected encrypted token vault and one-time state store. It has no insecure file or plaintext fallback.
- OAuth state: cryptographically random, ten-minute expiry, one-time consume.
- Callback identity: fetches the account identity from Meta and requires both the username remradar and the user ID returned by the authorization-code exchange to match.
- Persistence occurs only after permission and identity checks pass.

## Implementation in this branch

apps/mcp-server/src/integrations/instagram-readonly-pilot.cjs provides:

1. begin({ workspaceId, initiatedBy }) — constructs the Instagram Business Login authorization URL using only instagram_business_basic; stores a one-time state record.
2. completeAuthorization({ code, state, providerError }) — consumes state, exchanges the one-time code, validates the granted read scope, exchanges for a long-lived token, verifies the exact account identity, and sends the token to the encrypted vault.
3. verifyConnection({ workspaceId }) — retrieves the token through the vault, rechecks the live Instagram identity, and verifies the observe-only invariant.

The module requires these injected contracts:

- stateStore.put({ key, value, expiresAt, oneTime })
- stateStore.consume({ key, now }) — must be atomic and one-time.
- tokenVault.saveEncrypted(record) — must encrypt the token using a managed key before durable storage.
- tokenVault.getDecrypted({ workspaceId, provider, accountAlias }) — server-only token retrieval; never expose its result to the browser or logs.

The module intentionally does not implement an insecure fallback for either store. The existing RADARMatrix repository documentation identifies production authentication and durable production persistence as infrastructure still to be completed. Do not wire the routes until the production identity, state store, encrypted vault, and deployment secret manager are ready.

## Meta developer setup required

In the Meta App Dashboard:

1. Use the Instagram API with Instagram Login / Business Login for Instagram product, not the legacy Basic Display API.
2. Confirm @remradar is a professional Business or Creator account.
3. Configure the exact redirect URI:
   https://<approved-radarmatrix-host>/api/integrations/instagram/callback
4. Configure the authorization flow to request only instagram_business_basic.
5. Add the app role/account required for Standard Access for this first-party account.
6. Keep the app in Development mode until the owner has tested the account and the required app settings.
7. Do not request publishing, comment-management, messaging, insights, or other permissions during this first connection.

Required server-side secrets/configuration (names only; values must be entered by the owner in the secret manager):

- META_INSTAGRAM_APP_ID
- META_INSTAGRAM_APP_SECRET
- META_INSTAGRAM_REDIRECT_URI
- META_INSTAGRAM_API_VERSION (pin to the version supported by the app; this branch defaults to v26.0)

Never commit these values, paste them into chat, place them in browser JavaScript, or include them in logs.

## Verification checklist before declaring CONNECTED

- [ ] The account is professional (Business or Creator).
- [ ] Meta consent screen shows only instagram_business_basic.
- [ ] Callback state is present, unexpired, and consumed once.
- [ ] Authorization code exchange succeeds server-side.
- [ ] Granted permission response contains instagram_business_basic.
- [ ] Long-lived token exchange succeeds.
- [ ] GET /{version}/me?fields=user_id,username returns remradar.
- [ ] Returned Instagram user ID matches the ID from the code exchange.
- [ ] Token vault confirms encrypted-at-rest persistence.
- [ ] A second verification call confirms the same account and token state.
- [ ] Logs, API responses, UI, audit events, and error messages contain no token or app secret.
- [ ] The integration record is OBSERVE_ONLY, with all mutation capabilities disabled.
- [ ] No webhook subscriptions are configured in this first phase; webhook ingestion is a separate follow-up after endpoint security and subscription requirements are reviewed.

## Explicitly out of scope for this phase

- Webhook subscription or comment/message ingestion.
- Insights (requires a separate permission decision; not requested here).
- Content publishing, comment replies, messaging, or any write scopes.
- Token refresh scheduling (must be implemented before relying on a 60-day token operationally).
- App Review / Advanced Access for third-party accounts.
- Production deployment or enabling any public callback route.

## Next implementation gate

Before exposing the OAuth start/callback routes, complete and test the production-backed one-time state store, encrypted token vault, authenticated founder-only route guard, CSRF/session binding, rate limits, audit events, and emergency revoke path. Then run this module's tests and a live Meta consent/identity canary with the owner present. A successful code-level test is not evidence of a live Meta connection.
