# Matrix IDE — Extension Host and Integration Action Boundary

Status: the fail-closed integration action dispatcher and API route are implemented; a separate Docker extension-host definition and offline, digest-pinned operator workflow now exist in `infra/extension-host/`. The host has not been deployed or connected to the Matrix API, and no production provider adapter is registered.

## Current verified state

- The IDE reads the authenticated extension registry and records governed metadata transitions.
- The registry does not download VSIX packages, resolve dependencies, or execute extension code.\n- `infra/extension-host/` defines a separate non-root code-server container on an internal Docker network, loopback-only host port, isolated named volumes, read-only root filesystem, resource limits and no Docker socket.\n- The initial package workflow is offline: the operator stages a VSIX, records its exact ID/version/SHA-256 in an approval manifest, and invokes a host-side script. The manifest starts empty. No marketplace or general internet egress is granted to the container.\n- The Docker service is a build artifact only. It has not been started, health-checked, penetration-tested or connected to the Matrix API.
- The IDE reads the shared Integration Gateway catalogue, including adapter names, permission scopes and supported action identifiers.
- The Integration Gateway now has a fail-closed server-side action dispatcher and authenticated Matrix API route. No production provider adapters are registered in the Matrix API composition yet, so every integration currently reports executionReady=false and executionReason=NO_ADAPTER_REGISTERED; action requests return 503 rather than simulating execution.
- Catalogue entries and declared supported actions are not evidence that a provider is connected, authorized, operational, or executable.

## Extension host target

A VS Code-compatible extension runtime must be a separate, owner-controlled service. Do not run third-party extension code inside the Matrix API process or Matrix Console browser context.

Required controls before enabling package installation:

1. **Dedicated isolation boundary** — separate non-root container or VM; no host Docker socket, host PID namespace, privileged mode, or unrestricted host filesystem.
2. **Scoped workspace mount** — only the explicitly selected project directory; no access to other project roots, .data, credentials, or Matrix runtime files.
3. **Network policy** — outbound allowlist for the selected marketplace and explicitly approved extension endpoints; no arbitrary inbound listener.
4. **Package provenance** — Open VSX or another explicitly approved registry; record publisher, extension ID, version, package digest, signature/provenance result, and license.
5. **Permission review** — inspect declared capabilities and required network/filesystem/process access before install; high-risk permissions require explicit founder approval.
6. **Resource limits** — CPU, memory, disk, process count, execution timeout and log limits.
7. **Lifecycle separation** — discover, review, download, verify, install, configure, enable, disable, update and remove must be distinct audited operations.
8. **Fail-closed status** — the IDE must show the host as unavailable until a live authenticated health check succeeds. Never simulate installation or host readiness.

The Matrix API should act as the authenticated control plane. The extension host should receive only short-lived, project-scoped capability grants; it must never receive the Matrix session cookie, TOTP secret, provider API keys, or unrestricted Matrix credentials.

## Extension host control-plane contract

The host adapter should expose a small versioned interface:

- GET /health — authenticated readiness and host version.
- GET /extensions — installed extension inventory and package provenance.
- POST /extensions/resolve — resolve a marketplace extension ID/version without installing.
- POST /extensions/install — install an already-reviewed, digest-pinned package.
- POST /extensions/:id/enable and /disable — change runtime state.
- POST /extensions/:id/update — update only to a reviewed, digest-pinned version.
- DELETE /extensions/:id — remove package and runtime state.

Every response must include a request ID and structured status. The Matrix API validates all IDs, versions, digests, project scopes and state transitions. A missing host URL, invalid host identity, missing token, failed health check, or incompatible protocol must disable all package operations.

## Integration action execution gate

The Integration Gateway remains the source of truth. Its dispatcher accepts only explicitly registered trusted server adapters. An action may be dispatched only when all conditions are true:

- a concrete server-side adapter is registered for the integration;
- executionReady=true is reported by that registered adapter, not inferred from the catalogue;
- adapter implementation and protocol version are compatible;
- authorization is AUTHORIZED_VERIFIED;
- a live health check reports connection AVAILABLE;
- the integration is not revoked or disabled;
- the caller has an assignment with the exact required scopes;
- input is validated against the adapter's schema;
- delegated authority and rate limits pass;
- write actions have a server-verifiable, single-use, scope-bound approval token; a client boolean or confirmation dialog is not approval;
- consent-gated actions have a server-verifiable consent token.

Credentials remain server-side and are referenced by environment-variable name only. The browser may receive action descriptions and redacted results, never raw credentials or unrestricted provider tokens. Every attempt, denial, timeout and result must be auditable. The dispatcher fails closed when approval/consent verifiers are not configured; the current IDE does not fabricate tokens or enable write actions through a browser prompt.

## Delivery sequence

1. Implement and test the isolated extension-host service and authenticated Matrix API adapter.
2. Configure a private host endpoint and secret references in the chosen deployment environment; do not publish the host directly.
3. Add marketplace discovery, package digest review, install/update and runtime lifecycle UI.
4. Register one provider adapter at a time, beginning with a read-only provider and its delegated-grant tests.
5. Add scoped assignments, health checks, audit views and approval-gated writes.
6. Run unit, API integration, security, browser and mobile-device tests before merging or deploying.

Until those prerequisites exist, the IDE deliberately exposes catalogue metadata and lifecycle review only. This is a security boundary, not a disabled feature pretending to be operational.
