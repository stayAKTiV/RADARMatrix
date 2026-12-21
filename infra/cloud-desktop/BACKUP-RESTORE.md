# Cloud desktop backup and restoration runbook

This runbook protects the three persistent volumes used by the RADARMatrix cloud desktop:

| Volume | Contents | Backup priority |
|---|---|---|
| `radarmatrix-cloud-desktop-workspace` | RADARMatrix source, local branches, documents, project files, and workspace data | Critical |
| `radarmatrix-cloud-desktop-config` | code-server settings, extensions, user preferences, and editor state | Important |
| `radarmatrix-cloud-desktop-local` | code-server local application state and cached user data | Useful; can be rebuilt in many cases |

The workspace is the source of truth for work performed in the cloud desktop. Git is not a complete backup because uncommitted changes, local files, ignored files, settings, and workspace-specific data may not be committed.

## Backup policy

Use three layers:

1. **Frequent local snapshots:** Keep recent archives on the persistent server for quick recovery.
2. **Off-host encrypted copies:** Copy archives to storage that does not depend on the same server or disk.
3. **Git pushes:** Push intentional source changes to the authorized repository, but do not rely on Git for secrets, ignored files, editor state, or local data.

A practical baseline is:

- Daily backup of the workspace.
- Weekly backup of configuration and local state.
- A backup before Docker image updates, repository migrations, or destructive maintenance.
- At least one off-host copy retained for each weekly cycle.
- A restore drill at least once per month.

Never store the only backup on the same volume that contains the source data.

## Pre-backup checks

Run these commands on the persistent server from the repository or operations directory:

```bash
date -u
free -h
df -h

docker volume inspect \
  radarmatrix-cloud-desktop-workspace \
  radarmatrix-cloud-desktop-config \
  radarmatrix-cloud-desktop-local
```

Check the desktop state:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps
```

For the cleanest backup, stop the desktop briefly so editor databases and settings are not changing while the archive is created:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml stop cloud-desktop
```

The named volumes remain intact after `stop`. Do not use `down -v`.

## Create a timestamped backup

Create a protected backup directory outside the Docker volumes:

```bash
sudo install -d -m 700 /var/backups/radarmatrix-cloud-desktop
```

Set a timestamp and archive each volume separately:

```bash
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR=/var/backups/radarmatrix-cloud-desktop/$STAMP
sudo install -d -m 700 "$BACKUP_DIR"

for volume in \
  radarmatrix-cloud-desktop-workspace \
  radarmatrix-cloud-desktop-config \
  radarmatrix-cloud-desktop-local
 do
  sudo docker run --rm \
    -v "$volume":/source:ro \
    -v "$BACKUP_DIR":/backup \
    alpine:3.20 \
    tar czf "/backup/${volume}.tar.gz" -C /source .
done
```

Create checksums and an inventory:

```bash
sudo bash -c "cd '$BACKUP_DIR' && sha256sum *.tar.gz > SHA256SUMS"
sudo bash -c "cd '$BACKUP_DIR' && find . -maxdepth 1 -type f -printf '%f %s bytes\\n' | sort > MANIFEST.txt"

sudo cat "$BACKUP_DIR/SHA256SUMS"
sudo cat "$BACKUP_DIR/MANIFEST.txt"
```

Restart the desktop:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d cloud-desktop
```

## Verify a backup without restoring it

Verify archive checksums:

```bash
sudo sha256sum -c "$BACKUP_DIR/SHA256SUMS"
```

List archive contents and check for expected paths:

```bash
sudo tar tzf "$BACKUP_DIR/radarmatrix-cloud-desktop-workspace.tar.gz" | sed -n '1,80p'
sudo tar tzf "$BACKUP_DIR/radarmatrix-cloud-desktop-config.tar.gz" | sed -n '1,80p'
```

Check that the workspace contains the expected repository or project directory:

```bash
sudo tar tzf "$BACKUP_DIR/radarmatrix-cloud-desktop-workspace.tar.gz" \
  | grep -E '(^|/)RADARMatrix(/|$)' \
  | sed -n '1,20p'
```

Check archive integrity by streaming it to `tar` without writing files:

```bash
for archive in "$BACKUP_DIR"/*.tar.gz; do
  echo "Checking $archive"
  sudo tar tzf "$archive" >/dev/null
done
```

## Encrypt an off-host copy

Do not upload unencrypted workspace archives to an untrusted destination. The workspace may contain private source, audit data, or local configuration.

Using GPG with an existing operations key:

```bash
sudo gpg --batch --yes --trust-model always \
  --recipient BACKUP_KEY_ID \
  --output "$BACKUP_DIR/radarmatrix-cloud-desktop-$STAMP.tar.gz.gpg" \
  --encrypt "$BACKUP_DIR/radarmatrix-cloud-desktop-workspace.tar.gz"
```

Encrypt each archive if configuration and local-state backups also leave the server:

```bash
for archive in "$BACKUP_DIR"/*.tar.gz; do
  sudo gpg --batch --yes --trust-model always \
    --recipient BACKUP_KEY_ID \
    --output "$archive.gpg" \
    --encrypt "$archive"
done
```

Copy encrypted files to an off-host backup destination using the approved storage tool. Keep the checksum file and a record of the encryption key identifier with the backup inventory, but never store a private key next to the archive.

## Retention and cleanup

Keep a short local rotation and a longer off-host rotation. Example local cleanup that retains the newest 14 timestamped directories:

```bash
sudo find /var/backups/radarmatrix-cloud-desktop \
  -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
  | sort -nr \
  | tail -n +15 \
  | cut -d' ' -f2- \
  | xargs -r sudo rm -rf
```

Review the command output before using it in a production script. Do not delete backup directories manually until an off-host copy and checksum have been verified.

## Restore preparation

A restore overwrites files in the selected volume. Confirm the incident, identify the target timestamp, and create a safety backup of the current state first.

```bash
STAMP_NOW="$(date -u +%Y%m%dT%H%M%SZ)"
SAFETY_DIR=/var/backups/radarmatrix-cloud-desktop/pre-restore-$STAMP_NOW
sudo install -d -m 700 "$SAFETY_DIR"

sudo docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/source:ro \
  -v "$SAFETY_DIR":/backup \
  alpine:3.20 \
  tar czf /backup/current-workspace.tar.gz -C /source .
```

Stop the desktop before restoring:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml stop cloud-desktop
```

Verify the selected archive before extraction:

```bash
sudo sha256sum -c "$BACKUP_DIR/SHA256SUMS"
sudo tar tzf "$BACKUP_DIR/radarmatrix-cloud-desktop-workspace.tar.gz" >/dev/null
```

## Restore the workspace volume

The safest method is to extract into a temporary volume, inspect it, then replace the live contents. This avoids leaving a half-restored workspace if the archive is damaged.

Create a temporary volume:

```bash
docker volume create radarmatrix-cloud-desktop-restore-test
```

Extract into the temporary volume:

```bash
docker run --rm \
  -v radarmatrix-cloud-desktop-restore-test:/restore \
  -v "$BACKUP_DIR":/backup:ro \
  alpine:3.20 \
  sh -c 'tar xzf /backup/radarmatrix-cloud-desktop-workspace.tar.gz -C /restore'
```

Inspect it:

```bash
docker run --rm \
  -v radarmatrix-cloud-desktop-restore-test:/restore:ro \
  alpine:3.20 \
  sh -c 'find /restore -maxdepth 3 -type f | sort | sed -n "1,120p"'
```

If the contents are correct, restore the live volume. This clears the current workspace first, so keep the safety archive until the desktop has been verified:

```bash
docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/live \
  -v radarmatrix-cloud-desktop-restore-test:/restore:ro \
  alpine:3.20 \
  sh -c 'find /live -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /restore/. /live/'
```

Remove the temporary volume after successful validation:

```bash
docker volume rm radarmatrix-cloud-desktop-restore-test
```

## Restore code-server configuration or local state

Restore these volumes only when settings, extensions, or local application state need recovery. A fresh configuration can be safer than restoring corrupted state.

Use the same temporary-volume procedure with the corresponding archive:

```bash
# Example for configuration
restore_volume() {
  volume="$1"
  archive="$2"
  temp="${volume}-restore-test"

  docker volume create "$temp" >/dev/null
  docker run --rm \
    -v "$temp":/restore \
    -v "$BACKUP_DIR":/backup:ro \
    alpine:3.20 \
    sh -c "tar xzf /backup/$archive -C /restore"

  docker run --rm \
    -v "$volume":/live \
    -v "$temp":/restore:ro \
    alpine:3.20 \
    sh -c 'find /live -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a /restore/. /live/'

  docker volume rm "$temp"
}

restore_volume \
  radarmatrix-cloud-desktop-config \
  radarmatrix-cloud-desktop-config.tar.gz
```

Restore local state only if the incident requires it:

```bash
restore_volume \
  radarmatrix-cloud-desktop-local \
  radarmatrix-cloud-desktop-local.tar.gz
```

## Restart and validate after restoration

Start the desktop:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d cloud-desktop
```

Check logs and service state:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps

docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml logs --tail=200 cloud-desktop
```

Open the desktop through the SSH tunnel and verify:

- The code-server login works.
- `/workspace/RADARMatrix` is present.
- Git reports the expected branch and local changes.
- Important untracked and ignored files are present.
- Extensions and editor settings are available if those volumes were restored.
- The Matrix Console typecheck and production build can run.
- The cloud-server runtime is reachable through the internal Docker network when expected.

Run the project checks from the restored workspace:

```bash
cd /workspace/RADARMatrix
npm run typecheck
npm run typecheck:matrix-console
npm run build:matrix-console
npm test
```

## Emergency recovery when the primary volume is damaged

If Docker reports volume or filesystem errors:

1. Stop the desktop service.
2. Do not delete the damaged volume.
3. Preserve Docker logs and host filesystem logs.
4. Copy the latest known-good archive to a separate location.
5. Create a new volume with a new name.
6. Restore into the new volume.
7. Temporarily update Compose to use the new volume and validate the desktop.
8. Keep the original volume until the restore is accepted.

Do not use `docker volume prune` during an incident. It can remove resources that are still needed for recovery.

## Automated scheduling

A systemd timer or cron job can run the backup script, but the script must:

- Stop or quiesce the desktop when consistency requires it.
- Use a timestamped destination.
- Create checksums.
- Check archive integrity.
- Encrypt before off-host transfer.
- Fail loudly on missing volumes or insufficient disk.
- Emit an operational log without printing secrets.
- Apply retention only after successful verification.

Do not schedule backups that silently overwrite one archive or silently ignore a failed Docker command.

## Data-loss safeguards

- Never use `docker compose down -v` during ordinary shutdown.
- Never restore over the live volume without a pre-restore safety archive.
- Never delete the only backup after a restore until the desktop and repository have been checked.
- Never store the only copy on the same server.
- Never include `.env` secrets in an unencrypted archive uploaded to shared storage.
- Record the backup timestamp, source volume, checksum, encryption key identifier, and restore verification result.
