# RADARMatrix cloud desktop disaster-recovery playbook

This playbook restores the RADARMatrix cloud desktop from the timestamped archives produced by `scripts/backup-volumes.sh`.

It covers the three cloud desktop volumes:

- `radarmatrix-cloud-desktop-workspace`
- `radarmatrix-cloud-desktop-config`
- `radarmatrix-cloud-desktop-local`

The playbook treats the workspace as critical data and uses the accompanying `SHA256SUMS` file as the integrity gate before any restore. It assumes Docker volumes and a persistent Ubuntu server.

This playbook does not restore the separate Ollama model volume, Open WebUI volume, or RADARMatrix runtime volume. Those require their own backup archives. The cloud desktop can be restored independently, then reconnected to the runtime stack.

## Recovery objectives

Set the target before starting:

| Objective | Meaning | Recommended target |
|---|---|---:|
| RPO | Maximum acceptable amount of lost workspace changes | One day when daily backups are the only scheduled copy |
| RTO | Target time to restore browser access | 1–4 hours, depending on server replacement and archive location |
| Integrity gate | Condition required before extraction | Matching SHA-256 manifest and readable tar archives |
| Rollback point | Existing state preserved before replacement | Current live volumes archived or retained under their original names |

Git pushes can reduce workspace RPO for committed source changes. They do not replace volume archives because they exclude uncommitted changes, ignored files, editor state, and other workspace data.

## Recovery triggers

Start this playbook when one of the following occurs:

- The cloud desktop workspace is deleted or corrupted.
- The persistent server fails and must be replaced.
- Docker volumes are lost after disk or filesystem damage.
- A bad deployment makes the editor unusable.
- A ransomware, credential compromise, or unauthorized-change event requires a clean rebuild.
- The workspace must be restored to a known-good point in time.

If the incident involves suspected credential theft, unauthorized access, or malware, treat recovery as a security incident. Rotate credentials and preserve evidence before restoring over the affected environment.

## Recovery roles and access

Recovery requires:

- SSH access to the target server.
- Root or Docker administration privileges.
- Access to the backup archive and its matching `SHA256SUMS` file.
- Access to the cloud-server repository checkout.
- The code-server password or a controlled method to reset it.
- GitHub access if the repository must be recloned.
- Access to the persistent runtime stack if the desktop must reconnect to Ollama or RADARMatrix.

Do not put private keys, API tokens, service-role keys, or code-server passwords into the archive directory or recovery commands.

## Incident classification

Choose the narrowest recovery path that solves the incident.

| Incident | Preferred action |
|---|---|
| One deleted file or recent accidental edit | Restore the file from Git, editor history, or a temporary extracted archive |
| Workspace corruption | Restore the workspace volume only |
| Broken code-server settings | Restore the config volume; preserve the workspace |
| Broken code-server cache/state | Recreate the local volume first; restore it only if required |
| Lost Docker volumes | Recreate all three volumes and restore from archives |
| Lost server | Provision a replacement server, install Docker, restore volumes, then start the stack |
| Suspected compromise | Preserve evidence, rotate secrets, rebuild cleanly, restore only vetted data |
| Missing or invalid archive | Use the next-newest verified archive or repository history; record the RPO breach |

Do not restore all volumes for a single-file mistake. Broad restoration increases the chance of overwriting newer work.

## Phase 1: Declare and preserve the incident

Record the following before changing the server:

- Incident start time in UTC.
- Current server name and IP address.
- Affected service and symptoms.
- Last known working time.
- Backup timestamp selected for recovery.
- Operator and approver.
- Commands executed and their results.
- Any suspected unauthorized access.

If the server is still reachable, preserve diagnostics:

```bash
date -u
hostnamectl
uname -a
free -h
df -h
sudo journalctl -u docker --since '24 hours ago' --no-pager > /tmp/docker-journal.txt
sudo docker ps -a > /tmp/docker-containers.txt
sudo docker volume ls > /tmp/docker-volumes.txt
```

If compromise is suspected, stop external access through the firewall or reverse proxy while preserving SSH access for responders. Do not delete containers, images, volumes, logs, or the affected server until the incident owner approves it.

## Phase 2: Locate the recovery archive

A valid backup directory has this structure:

```text
YYYYMMDDTHHMMSSZ/
├── SHA256SUMS
├── MANIFEST.txt
├── radarmatrix-cloud-desktop-workspace.tar.gz
├── radarmatrix-cloud-desktop-config.tar.gz
└── radarmatrix-cloud-desktop-local.tar.gz
```

List available local backups:

```bash
sudo find /var/backups/radarmatrix-cloud-desktop \
  -mindepth 1 -maxdepth 1 -type d \
  -printf '%f\n' | sort
```

Select the newest backup that predates the incident and is known to be complete:

```bash
export BACKUP_DIR=/var/backups/radarmatrix-cloud-desktop/YYYYMMDDTHHMMSSZ
sudo test -f "$BACKUP_DIR/SHA256SUMS"
sudo test -f "$BACKUP_DIR/MANIFEST.txt"
```

If the archive is on off-host storage, copy the entire timestamped directory to a staging directory on the recovery server. Preserve filenames and permissions.

```bash
sudo install -d -m 700 /var/recovery/radarmatrix-cloud-desktop
# Copy the selected timestamp directory into this staging directory using the approved storage tool.
```

Do not begin extraction from a partially downloaded archive.

## Phase 3: Verify the manifest before restoration

Change to the selected backup directory and verify every archive:

```bash
cd "$BACKUP_DIR"
sudo sha256sum -c SHA256SUMS
```

Expected output for each archive is:

```text
radarmatrix-cloud-desktop-*.tar.gz: OK
```

If any file reports `FAILED` or is missing:

1. Stop the restore.
2. Do not attempt extraction.
3. Re-copy the archive from off-host storage.
4. Re-run the checksum verification.
5. If it still fails, select the next verified backup.
6. Record the failed archive and checksum in the incident log.

Verify the archive structure:

```bash
for archive in "$BACKUP_DIR"/*.tar.gz; do
  echo "Checking $archive"
  sudo tar tzf "$archive" >/dev/null
 done
```

Inspect the manifest and archive sizes:

```bash
sudo cat "$BACKUP_DIR/MANIFEST.txt"
sudo ls -lh "$BACKUP_DIR"/*.tar.gz
```

A matching checksum proves that the archive matches the manifest. It does not prove that the files were logically correct when the backup was created. Use the backup timestamp, incident timeline, and post-restore project tests for that decision.

## Phase 4: Stop the desktop and preserve the current state

Stop code-server before changing its volumes:

```bash
cd /opt/radarmatrix/RADARMatrix
sudo docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml stop cloud-desktop
```

If the current volumes still exist, create a pre-restore safety archive before overwriting anything:

```bash
STAMP_NOW="$(date -u +%Y%m%dT%H%M%SZ)"
SAFETY_DIR="/var/backups/radarmatrix-cloud-desktop/pre-restore-$STAMP_NOW"
sudo install -d -m 700 "$SAFETY_DIR"

for volume in \
  radarmatrix-cloud-desktop-workspace \
  radarmatrix-cloud-desktop-config \
  radarmatrix-cloud-desktop-local
 do
  if sudo docker volume inspect "$volume" >/dev/null 2>&1; then
    sudo docker run --rm \
      -v "$volume":/source:ro \
      -v "$SAFETY_DIR":/backup \
      alpine:3.20 \
      tar czf "/backup/${volume}.tar.gz" -C /source .
  fi
done

sudo sha256sum "$SAFETY_DIR"/*.tar.gz | sudo tee "$SAFETY_DIR/SHA256SUMS"
```

Keep this safety archive until the restored workspace has passed validation and the recovery owner accepts it.

## Phase 5: Restore using temporary volumes

Use temporary volumes first. This allows inspection before the live volumes are replaced.

Set the selected backup directory:

```bash
export BACKUP_DIR=/var/backups/radarmatrix-cloud-desktop/YYYYMMDDTHHMMSSZ
```

Create temporary restore volumes:

```bash
sudo docker volume create radarmatrix-restore-workspace
sudo docker volume create radarmatrix-restore-config
sudo docker volume create radarmatrix-restore-local
```

Extract each archive:

```bash
sudo docker run --rm \
  -v radarmatrix-restore-workspace:/restore \
  -v "$BACKUP_DIR":/backup:ro \
  alpine:3.20 \
  tar xzf /backup/radarmatrix-cloud-desktop-workspace.tar.gz -C /restore

sudo docker run --rm \
  -v radarmatrix-restore-config:/restore \
  -v "$BACKUP_DIR":/backup:ro \
  alpine:3.20 \
  tar xzf /backup/radarmatrix-cloud-desktop-config.tar.gz -C /restore

sudo docker run --rm \
  -v radarmatrix-restore-local:/restore \
  -v "$BACKUP_DIR":/backup:ro \
  alpine:3.20 \
  tar xzf /backup/radarmatrix-cloud-desktop-local.tar.gz -C /restore
```

Inspect the restored volumes:

```bash
sudo docker run --rm \
  -v radarmatrix-restore-workspace:/restore:ro \
  alpine:3.20 \
  find /restore -maxdepth 3 -type f | sort | sed -n '1,160p'

sudo docker run --rm \
  -v radarmatrix-restore-config:/restore:ro \
  alpine:3.20 \
  find /restore -maxdepth 3 -type f | sort | sed -n '1,120p'
```

Confirm the workspace contains the expected repository:

```bash
sudo docker run --rm \
  -v radarmatrix-restore-workspace:/restore:ro \
  alpine:3.20 \
  test -d /restore/RADARMatrix
```

If the repository is stored at a different workspace path, adjust the validation and later commands accordingly.

## Phase 6: Replace the live volumes

The live volume replacement is destructive. Confirm the following before proceeding:

- The selected archive passed `sha256sum -c`.
- The temporary restore volumes were inspected.
- The current live volumes were safety-archived when possible.
- The recovery owner approved the timestamp.
- The desktop service is stopped.

Clear and copy each live volume:

```bash
sudo docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/live \
  -v radarmatrix-restore-workspace:/restore:ro \
  alpine:3.20 \
  sh -c 'find /live -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /restore/. /live/'

sudo docker run --rm \
  -v radarmatrix-cloud-desktop-config:/live \
  -v radarmatrix-restore-config:/restore:ro \
  alpine:3.20 \
  sh -c 'find /live -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /restore/. /live/'

sudo docker run --rm \
  -v radarmatrix-cloud-desktop-local:/live \
  -v radarmatrix-restore-local:/restore:ro \
  alpine:3.20 \
  sh -c 'find /live -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /restore/. /live/'
```

Remove only the temporary restore volumes after the copy succeeds:

```bash
sudo docker volume rm \
  radarmatrix-restore-workspace \
  radarmatrix-restore-config \
  radarmatrix-restore-local
```

If any copy fails, do not remove the temporary volumes. Preserve them for retry or inspection.

## Phase 7: Start and validate the desktop

Start the service:

```bash
cd /opt/radarmatrix/RADARMatrix
sudo docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d cloud-desktop
```

Check service state and logs:

```bash
sudo docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps

sudo docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml logs --tail=200 cloud-desktop
```

Verify the server-side listener:

```bash
curl -I http://127.0.0.1:${CLOUD_DESKTOP_PORT:-8080}
```

Create an SSH tunnel from the operator computer:

```bash
ssh -N -L 8080:127.0.0.1:${CLOUD_DESKTOP_PORT:-8080} USER@SERVER
```

Open `http://127.0.0.1:8080` and validate:

- The code-server login works.
- The restored workspace is visible.
- The expected Git branch is present.
- Local changes, ignored files, and important documents are present.
- Editor settings and extensions are available when the config volume was restored.
- The integrated terminal starts correctly.
- The desktop can reach `http://radarmatrix-runtime:4173` when the runtime stack is running.
- The desktop can reach `http://ollama:11434` from containers when model services are running.

## Phase 8: Validate the restored RADARMatrix project

From the restored integrated terminal:

```bash
cd /workspace/RADARMatrix
npm ci
npm --prefix apps/matrix-console ci
npm run typecheck
npm run typecheck:matrix-console
npm run build:matrix-console
npm test
```

If dependencies are restored from the workspace, still run `npm ci` to ensure the installation matches the lockfiles.

Run the cloud desktop smoke checks after the UI is available. Confirm that no credentials or private environment files were accidentally restored into a public workspace path.

## Phase 9: Reconnect the runtime stack

If the server itself was replaced, restore or recreate the cloud-server stack separately:

```bash
cd /opt/radarmatrix/RADARMatrix
sudo docker compose \
  --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml up -d --build
```

Check the runtime:

```bash
curl -fsS http://127.0.0.1:${RADARMATRIX_PORT:-4173}/api/health
```

Pull Ollama models only when the model volume is absent or intentionally rebuilt. Model pulls are not part of the cloud desktop volume archives:

```bash
sudo docker compose \
  --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml exec ollama \
  ollama pull "$OLLAMA_MODEL"
```

Verify the shared network:

```bash
sudo docker network inspect radarmatrix-internal
```

Keep the desktop, runtime, and Ollama services bound to loopback at the host layer unless the reverse proxy and authentication policy are ready.

## Replacement-server recovery

When the original server is unavailable:

1. Provision a clean persistent Ubuntu server.
2. Apply OS updates and configure SSH keys.
3. Configure the firewall for SSH and the chosen reverse-proxy ports only.
4. Install Docker Engine and the Compose plugin.
5. Clone or copy the RADARMatrix deployment files.
6. Install `infra/cloud-server/.env` and `infra/cloud-desktop/.env` from the approved secret source.
7. Start the cloud-server stack to create `radarmatrix-internal`.
8. Create the cloud desktop volumes by starting its Compose stack once.
9. Stop the cloud desktop.
10. Copy the selected timestamped backup directory to the new server.
11. Verify `SHA256SUMS` before extraction.
12. Restore through temporary volumes and inspect the contents.
13. Replace the live volumes.
14. Start and validate the cloud desktop.
15. Restore or repull Ollama and Open WebUI data according to their separate runbooks.
16. Update DNS or the reverse proxy only after local and tunnel validation passes.
17. Confirm the public service health check and operator login.
18. Record the new server identity, backup timestamp, validation results, and any RPO loss.

Do not point public DNS to the replacement server before authentication, TLS, firewall, and restore checks pass.

## Security-incident recovery

If the incident may involve stolen credentials or unauthorized actions:

1. Isolate the affected server from public traffic.
2. Preserve logs and disk evidence.
3. Revoke and rotate SSH keys, GitHub tokens, Render tokens, API keys, database keys, and code-server passwords as appropriate.
4. Rebuild on a clean server instead of trusting the affected host.
5. Verify the selected backup predates the suspected compromise.
6. Scan restored workspace data before making it available.
7. Restore only required configuration; prefer fresh configuration for the code-server volume.
8. Re-enable services gradually behind authentication.
9. Review approval, audit, and connector activity after recovery.
10. Record the incident and update the threat model.

Do not restore potentially compromised configuration or scripts without review.

## Rollback after an unsuccessful restore

If the restored desktop fails validation:

1. Stop the cloud desktop.
2. Preserve the failed restored state as a diagnostic archive.
3. Restore the pre-restore safety archive into temporary volumes.
4. Replace the live volumes with the safety copy.
5. Start the desktop and confirm the previous state is back.
6. Select an older verified backup or investigate the restore failure.

Never delete the safety archive during the same recovery window.

## Recovery completion checklist

The recovery owner may close the incident only after all applicable checks pass:

- [ ] Selected archive timestamp and RPO recorded.
- [ ] `SHA256SUMS` passed before extraction.
- [ ] Tar archive integrity passed.
- [ ] Current live state preserved before overwrite.
- [ ] Temporary restore volumes inspected.
- [ ] Workspace volume restored.
- [ ] Configuration volume restored or intentionally rebuilt.
- [ ] Local-state volume restored or intentionally rebuilt.
- [ ] Desktop container is running without restart loops.
- [ ] SSH tunnel connection works.
- [ ] Code-server login works.
- [ ] Repository, branch, uncommitted files, and key documents are present.
- [ ] Typecheck and production build pass.
- [ ] Relevant test suites pass.
- [ ] Runtime and Ollama connectivity is verified where required.
- [ ] Authentication, firewall, and reverse-proxy controls are active.
- [ ] Off-host backup copy is verified.
- [ ] Cron backup is enabled and a post-recovery backup succeeds.
- [ ] Incident log contains commands, timestamps, operator, approver, and outcome.

Run a new backup after recovery and verify its manifest before declaring the system stable.
