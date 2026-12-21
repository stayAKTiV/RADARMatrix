# RADARMatrix Cloudflare snapshot gateway (staging)

This is a staging-only R2 gateway for encrypted backups of the isolated code-server extension host. It is deliberately separate from the live `radarmatrix` Worker and the live Render services.

## Existing Cloudflare resources inspected

- Account: remRADAR-linked Cloudflare account.
- Existing private bucket: `radarmatrix-artifacts-staging` (created 2026-12-18, WEUR).
- Existing Access application: `RADARMatrix Control Centre` for `matrix.radarcharts.net`.
- No Cloudflare Tunnel was present at inspection time.

The existing bucket is reused; this code does not create, delete, expose, or change its configuration. Do not enable public R2 access or attach a public bucket domain.

## Security findings that block exposure

The current Access application policy is named `TEMPORARY — RADARMatrix Access bypass (restore OTP)` and its decision is `bypass` with `everyone` included. That means the existing Access application is not currently enforcing identity authentication. Do not treat `matrix.radarcharts.net` as protected by Access until the owner restores a restrictive identity policy and verifies it.

This implementation does not modify that policy. Do not route the extension host through the existing hostname until the Access policy is corrected and tested. Do not expose the Render origin as an alternate route around Access.

## Worker contract

Suggested staging Worker name: `radarmatrix-extension-backup-staging`.

Required bindings:
- R2 binding `BACKUPS` → existing bucket `radarmatrix-artifacts-staging`.
- Secret `EXTENSION_BACKUP_TOKEN` → randomly generated secret of at least 32 characters. Set it with the Cloudflare secret manager; never commit it or put it in a URL.

Endpoints:
- `GET /health` — non-sensitive liveness response.
- `PUT /v1/snapshots/{snapshotId}` — authenticated upload of a client-side encrypted archive.
- `GET /v1/snapshots` — authenticated list of the founder workspace's snapshots.
- `GET|HEAD /v1/snapshots/{snapshotId}` — authenticated restore download / metadata check.

The object prefix is fixed to `radarmatrix/founder/snapshots/`. Snapshot IDs are validated. The gateway has no delete endpoint, no public object URL, no CORS allowance, and no general-purpose object-key parameter. Uploads are limited to 50 MiB and require a SHA-256 header plus `x-snapshot-encryption: age-v1`. The Worker stores opaque encrypted bytes; it does not receive the decryption key.

## Backup/restore protocol

1. Stop or quiesce code-server writes before creating a consistent workspace snapshot.
2. Archive only approved workspace/configuration paths. Exclude `.env`, credentials, tokens, SSH private keys, browser profiles, caches, and temporary files unless a separate explicit backup policy is approved.
3. Compress and encrypt client-side using age. Keep the age identity/private key outside Render, Cloudflare, the repository, and the archive itself. Losing that key makes backups unrecoverable.
4. Compute SHA-256 over the encrypted archive.
5. Upload the encrypted `.tar.zst.age` bytes using the bearer token, digest header and encryption marker.
6. For restore, download the object, verify the SHA-256 before decryption, decrypt on the trusted host, inspect the archive paths, then restore into a fresh workspace volume. Never extract an untrusted archive as root.

This Worker does not yet automate host quiescence, archive creation, age key management, scheduled uploads, retention, or restore. A Render Free service may sleep or restart before a sync; this gateway does not make that service persistent or guarantee zero data loss. A periodic upload interval must be paired with explicit recovery-point objectives and a manual pre-shutdown backup.

## Deploy gate

Do not deploy or route traffic until all of the following are true:

- Owner confirms the Access bypass policy has been replaced with a restrictive founder-only identity policy.
- A separate staging Access application or verified private route protects the staging UI; the public Render origin cannot bypass that control.
- The Worker is deployed as a new staging Worker, not as an update to `radarmatrix`.
- The existing bucket remains private and the Worker binding points only to `radarmatrix-artifacts-staging`.
- `EXTENSION_BACKUP_TOKEN` is set as a secret and supplied to the host through a secret manager.
- An encrypted synthetic archive is uploaded, listed, downloaded, hash-verified, decrypted and restored in a disposable volume.
- Restore behavior is tested after a simulated Render restart/spin-down.
- Size limits, failure behavior, retention, RPO and RTO are documented.

No Cloudflare resource, Access policy, DNS record, Render service, environment variable, or production deployment is changed by this source-only implementation.
