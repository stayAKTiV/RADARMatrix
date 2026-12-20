# Project Intelligence Security and Evidence Contract

**Scope:** RADARMatrix Project Intelligence and Project Explorer.
**Current implementation:** feature branch `feat/instagram-remradar-readonly-pilot`.
**Release state:** not merged and not production deployed.

## Project API authentication boundary

The Project Intelligence HTTP routes are read-only. In production they fail closed unless the server composition supplies a trusted `authenticateRequest(request)` adapter.

The adapter must return a verified context with:

```js
{
  caller_id: "stable authenticated subject",
  workspace_id: "workspace resolved from verified membership",
  permissions: ["projects:read"]
}
```

The adapter must validate the actual authentication credential (including signature, issuer, audience, expiry and applicable not-before claims), resolve the caller's workspace membership, and derive permissions from trusted server-side authorization data. It must not accept caller identity, workspace or permissions from request headers or body fields.

The project API enforces:
- a non-empty authenticated caller and workspace;
- explicit `projects:read` permission (or a trusted wildcard permission);
- equality between the authenticated workspace and the server-configured project workspace;
- GET-only access; all project mutations return 405.

When no trusted adapter is supplied in production, the project routes return `PROJECT_AUTHENTICATOR_UNAVAILABLE` (503). This is intentional. It is not an OAuth implementation and it does not claim that production authentication is configured.

Development mode retains the existing local identity shim for local tests only. It must never be enabled in production.

## Evidence contract

A delivery-state label is not evidence. A gated state is downgraded to `UNKNOWN` unless at least one evidence record has both a supported evidence kind and the required fields.

Every accepted evidence record also requires a trusted source attestation:
- `sourceVerified: true`
- non-empty `verifiedBy`
- parseable `verifiedAt`

State-specific minimum fields:

| State | Required evidence |
|---|---|
| IMPLEMENTED | Repository, 40-character commit SHA and recorded timestamp; or a merged PR with repository, merge commit SHA and merged timestamp |
| TESTED | CI/test run ID, successful conclusion, exact commit SHA and completion timestamp |
| CONNECTED | Provider, connected/operational result and check timestamp |
| DEPLOYED | Environment, successful deployment result, exact commit SHA and deployment timestamp |
| VERIFIED | Independent verification, passed checks, verifier identity and verification timestamp |

The service performs structural validation. **It does not itself query GitHub, Cloudflare or provider APIs to prove the attestation.** Only a trusted server-side evidence verifier may write `sourceVerified` records. The GitHub read-only adapter is currently a separate, delegated-authority component and is not wired into Project Intelligence. Until that integration is implemented and tested, do not treat catalogue attestation fields as cryptographic proof or claim live upstream verification.

## Integration readiness vocabulary

Project views distinguish:
- `ADAPTER_NOT_IMPLEMENTED`
- `ACCESS_DENIED`
- `AUTHORIZATION_REQUIRED`
- `CONNECTION_UNKNOWN`
- `CONNECTION_FAILED`
- `OPERATIONAL`
- `UNKNOWN_INTEGRATION`

An integration is operational only when its adapter is implemented, discovery is complete, authorization is verified and connection state is available. Catalogue presence alone never means connected.

## Repository ownership

A repository may legitimately host a primary project plus extension scaffolds, subprojects or documentation/skill homes. Duplicate-binding warnings are raised only when multiple projects claim the same repository as their primary source. Shared non-primary bindings are not treated as accidental duplicates.

## Verification and release boundary

The automated tests cover:
- trusted identity overriding caller-supplied identity headers;
- missing identity and missing read permission;
- cross-workspace denial;
- production fail-closed behaviour when no trusted authenticator exists;
- rejection of evidence labels without source attestation;
- evidence requirements for successful CI and independent verification;
- integration readiness distinctions;
- primary repository collision detection.

Passing tests does not constitute production authentication, upstream evidence verification, live GitHub integration, merge approval or deployment approval.


## Delegated GitHub project health

`GET /api/projects/github-health` exposes the read-only repository inspector used by Project Explorer.

The inspector:
- accepts only repository references in `owner/name` form;
- calls the existing allowlisted `github.read.branches` and, where a verified commit is recorded, `github.read.commit` operations;
- obtains a delegated read grant separately for each project/repository binding through the trusted `githubAuthorityFor` composition callback;
- never accepts a grant, agent identity or workspace from the HTTP request;
- reports unavailable/denied states honestly and never infers that a repository is healthy from catalogue presence.

The adapter and authority resolver are optional composition dependencies. They are not created from user-supplied environment data by the Brand Studio HTTP handler. Without a connected adapter the endpoint reports `ADAPTER_UNAVAILABLE`; without a trusted grant resolver it reports `DELEGATED_AUTHORITY_NOT_CONFIGURED`. This is expected until the existing GitHub adapter, its server-held grant-integrity service and an approved read-only delegated grant are bound by the trusted composition root.

The Project Explorer displays this result separately from static catalogue metadata. Mock-adapter tests prove request shape and fail-closed behavior only; they do not prove a live GitHub connection.

## Cloudflare Access authentication

The Brand Studio project API can use Cloudflare Access as its trusted identity provider through `createConfiguredCloudflareProjectAuthenticator`.

Production configuration (set in the hosting environment; do not commit values):
- `RADARMATRIX_ACCESS_TEAM_DOMAIN`: the exact HTTPS team issuer, for example `https://<team-name>.cloudflareaccess.com`.
- `RADARMATRIX_ACCESS_AUD`: the Access application's exact AUD tag.
- `RADARMATRIX_ACCESS_ALLOWED_EMAILS`: comma-separated, explicit email allowlist for `projects:read`.

The verifier reads only `Cf-Access-Jwt-Assertion`; validates the RS256 signature against the team's published JWKS; pins the issuer and application audience; checks expiry and not-before; and refreshes the JWKS once when a token references an unknown key. It does not trust the unsigned convenience email header, caller-supplied workspace headers, or authorization claims embedded in the JWT.

The initial authorization resolver is intentionally single-workspace and read-only: an allowlisted email receives `projects:read` for the configured `RADARMATRIX_WORKSPACE_ID`; other authenticated users receive no project permission. Replace this resolver with the trusted membership/role service before enabling multiple workspaces or broader Control Centre permissions.

The Cloudflare Access application and its default-deny Allow policy must still be created and scoped to the intended Control Centre hostname in Cloudflare Zero Trust. This code does not create or modify Cloudflare resources. Until the team domain, AUD tag and allowlist are configured, production project routes remain unavailable (fail closed). The broader Control Centre API routes retain their existing authentication boundary and are not silently upgraded by this project-only adapter.
