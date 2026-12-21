# RADARMatrix isolated Docker extension host

This is a separate code-server runtime for reviewed VS Code-compatible extensions. It is deliberately not connected to the Matrix API dispatcher yet.

## Security boundary

- Separate container, workspace, configuration, extension and VSIX-staging volumes.
- Non-root `coder` process; dropped Linux capabilities; no-new-privileges; read-only root filesystem.
- No Docker socket, host PID namespace, privileged mode or host workspace mount.
- Dedicated Docker network marked `internal: true`; the extension host has no direct marketplace or general internet egress.
- The web IDE is published only on host loopback (default `127.0.0.1:8090`) for an SSH tunnel.
- CPU, memory and PID limits are set in Compose.
- Extensions are installed from locally staged VSIX packages only, with an exact ID/version/SHA-256 approval manifest.
- The approval manifest is mounted read-only. No extension is pre-approved by default.
- This is an execution environment: an approved extension can still execute code within its container and access the mounted workspace. Review packages before approving them.

## Start

Copy `.env.example` to `.env`, set a unique strong `EXTENSION_HOST_PASSWORD`, and start the service:

```bash
cp .env.example .env
cp approved-extensions.example.json approved-extensions.json
chmod 600 .env
# Edit .env and set EXTENSION_HOST_PASSWORD.
docker compose -f docker-compose.yml up -d --build
```

Open a tunnel from the operator device:

```bash
ssh -N -L 8090:127.0.0.1:8090 USER@SERVER
```

Then open `http://127.0.0.1:8090` and authenticate with the extension-host password.

## Extension package review and installation

The host has no internet egress. Obtain a VSIX package separately, inspect publisher, source, license, requested capabilities and release provenance, and calculate its SHA-256 digest. Add a reviewed entry to `approved-extensions.json`:

```json
{
  "schemaVersion": 1,
  "policy": "offline-vsix-sha256-pinned",
  "extensions": [
    {
      "id": "publisher.extension",
      "version": "1.2.3",
      "sha256": "64-character-lowercase-sha256",
      "publisher": "publisher",
      "license": "SPDX identifier or reviewed license reference",
      "source": "reviewed package source",
      "reviewedAt": "YYYY-MM-DD",
      "reviewedBy": "founder"
    }
  ]
}
```

The example manifest is intentionally empty. Do not add an extension until its exact VSIX has been reviewed and its digest verified independently.

Stage a package into the dedicated inbox volume and install only the exact approved tuple:

```bash
chmod 0755 scripts/manage-extension-host.sh
./scripts/manage-extension-host.sh stage ./publisher.extension-1.2.3.vsix
./scripts/manage-extension-host.sh install publisher.extension 1.2.3 publisher.extension-1.2.3.vsix
./scripts/manage-extension-host.sh list
```

Uninstall requires an explicit confirmation flag and interactive confirmation:

```bash
./scripts/manage-extension-host.sh uninstall publisher.extension --confirm
```

Do not install directly from a marketplace URL inside the container. The digest-pinned offline workflow prevents a mutable marketplace response from silently changing the approved package.

## Matrix integration status

This service is not yet registered with the Matrix API. The Matrix IDE must continue to report the extension host as unavailable until a future control-plane adapter implements authenticated host identity, health checks, project-scoped grants, package review, audited lifecycle operations and server-side approvals. Do not expose the container port publicly or attach it to the general Matrix runtime network.

## Stop

```bash
docker compose -f docker-compose.yml down
```

Named volumes are retained. Back them up before removing or replacing volumes.
