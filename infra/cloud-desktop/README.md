# RADARMatrix persistent cloud desktop

This bundle provides a persistent browser-accessible development desktop using code-server. It is designed for the RADARMatrix repository, Matrix IDE work, and Halo OS operations.

It is not a full graphical Linux desktop. It is a web IDE with a persistent workspace, terminal, Git, Node.js, and access to the RADARMatrix project. A full Xfce/noVNC desktop would require a separate VM image and a larger attack surface.

## Design boundaries

- The service binds to `127.0.0.1:8080` on the server.
- Remote access should use an SSH tunnel or an authenticated TLS reverse proxy.
- The container does not mount `/var/run/docker.sock`.
- The container does not run privileged and drops all Linux capabilities.
- The workspace and code-server configuration use named persistent volumes.
- The host filesystem is not mounted into the editor.
- Do not place production secrets in the workspace or terminal history.

## Requirements

- Persistent Ubuntu server with Docker Engine and the Compose plugin.
- The `radarmatrix-internal` Docker network created by the cloud-server stack.
- SSH access for first setup.
- A GitHub access method if the repository is private. Use a short-lived token or SSH deploy key; do not put credentials in `.env`.

## First deployment

Start the RADARMatrix cloud-server stack first so the shared network exists:

```bash
cd RADARMatrix
cp infra/cloud-server/.env.example infra/cloud-server/.env
chmod 600 infra/cloud-server/.env
$EDITOR infra/cloud-server/.env

docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml up -d --build
```

Then build and start the desktop:

```bash
cp infra/cloud-desktop/.env.example infra/cloud-desktop/.env
chmod 600 infra/cloud-desktop/.env
$EDITOR infra/cloud-desktop/.env

docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d --build
```

Check the service:

```bash
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps
```

## Initialize the persistent workspace

Create an SSH tunnel from your local computer:

```bash
ssh -N -L 8080:127.0.0.1:8080 USER@SERVER
```

Open `http://127.0.0.1:8080` in your local browser and sign in with `CLOUD_DESKTOP_PASSWORD`.

Open the integrated terminal in code-server and clone the repository into the persistent workspace:

```bash
cd /workspace
git clone --branch main https://github.com/remRADAR/RADARMatrix.git
cd /workspace/RADARMatrix
npm ci
npm --prefix apps/matrix-console ci
```

For a private repository, authenticate Git interactively or use an SSH deploy key installed through the server's normal secret-management process. Never write a GitHub token into the Compose file.

## Connect to the RADARMatrix runtime

The desktop shares the `radarmatrix-internal` Docker network with the runtime. Containers can reach the governed API at:

```text
http://radarmatrix-runtime:4173
```

The Ollama service is available to containers at:

```text
http://ollama:11434
```

Keep these addresses internal. Public browser traffic should enter through a TLS reverse proxy and an authenticated application boundary.

## Halo OS workflow

The current repository includes the Halo OS route and navigation surface, but Halo OS is not yet a fully implemented operating shell. Use the cloud desktop to develop it inside the Matrix Console workspace:

1. Open `/workspace/RADARMatrix` in code-server.
2. Run `npm --prefix apps/matrix-console run dev -- --host 0.0.0.0` when a preview port is intentionally proxied.
3. Implement Halo OS against the existing console routing, design tokens, authority boundaries, and runtime health APIs.
4. Keep connector and mutation controls behind the existing approval gates.
5. Validate with the root typecheck, Matrix Console typecheck, production build, and security suites.

The cloud desktop is an operator and development surface. It does not grant the browser arbitrary host execution authority.

## Updates

Rebuild the desktop image when the base image or Node version needs updating:

```bash
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml pull

docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d --build
```

The named workspace volume remains in place during ordinary `up` and `down` operations.

## Back up the workspace

Back up the persistent workspace before upgrades:

```bash
mkdir -p backups

docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/source:ro \
  -v "$PWD/backups":/backup \
  alpine:3.20 \
  tar czf /backup/radarmatrix-cloud-desktop-$(date -u +%Y%m%dT%H%M%SZ).tgz -C /source .
```

Back up the code-server configuration volume separately if extensions and user settings must be preserved.

## Install the automated daily backup

The repository includes a backup script that archives the workspace, code-server configuration, and local-state volumes. It writes a timestamped directory, creates `SHA256SUMS`, verifies every checksum, checks tar integrity, prevents overlapping runs with `flock`, and removes backups older than the configured retention period.

Install the configuration:

```bash
sudo install -d -m 700 /etc/radarmatrix
sudo cp infra/cloud-desktop/cloud-desktop-backup.conf.example \
  /etc/radarmatrix/cloud-desktop-backup.conf
sudo chmod 600 /etc/radarmatrix/cloud-desktop-backup.conf
sudo $EDITOR /etc/radarmatrix/cloud-desktop-backup.conf
```

Install the executable script at the path used by the supplied cron file:

```bash
sudo install -D -m 750 \
  infra/cloud-desktop/scripts/backup-volumes.sh \
  /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/backup-volumes.sh
```

Install the daily schedule:

```bash
sudo crontab infra/cloud-desktop/radarmatrix-cloud-desktop-backup.cron
```

The schedule runs daily at **02:30 UTC**. Run a manual test before relying on cron:

```bash
sudo RADARMATRIX_BACKUP_CONFIG=/etc/radarmatrix/cloud-desktop-backup.conf \
  /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/backup-volumes.sh
```

Inspect the result:

```bash
sudo find /var/backups/radarmatrix-cloud-desktop -maxdepth 2 -type f -print | sort
sudo tail -n 100 /var/log/radarmatrix-cloud-desktop-backup.log
```

The backup directory is local to the server. Copy verified archives to encrypted off-host storage using the procedure in [`BACKUP-RESTORE.md`](BACKUP-RESTORE.md). A local cron backup alone does not protect against total server or disk loss.

## Install the backup health checker

The health checker runs after the backup window and verifies that a recent timestamped backup exists, all three archives are present, the `SHA256SUMS` manifest passes, and every tar archive is readable. It writes the last successful or failed check under `HEALTH_STATE_DIR` and exits non-zero on failure.

Install the script and schedule:

```bash
sudo install -D -m 750 \
  infra/cloud-desktop/scripts/check-backup-health.sh \
  /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/check-backup-health.sh

sudo crontab infra/cloud-desktop/radarmatrix-cloud-desktop-health.cron
```

The supplied schedule runs daily at **03:00 UTC**, thirty minutes after the backup job. The default `MAX_AGE_HOURS=30` allows for a delayed or slow backup while still detecting a missed daily run.

Optional alert destinations can be configured in `/etc/radarmatrix/cloud-desktop-backup.conf`:

```text
ALERT_WEBHOOK_URL=https://alerts.example.invalid/hooks/...
ALERT_EMAIL=ops@example.com
```

The webhook URL is treated as a secret. Keep the configuration file mode `600`. The server needs `curl` for webhook alerts and a configured `mail` command for email alerts. Syslog and the cron log are used regardless of optional alert configuration.

Run a manual check before relying on cron:

```bash
sudo RADARMATRIX_BACKUP_CONFIG=/etc/radarmatrix/cloud-desktop-backup.conf \
  /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/check-backup-health.sh
```

Inspect state and logs:

```bash
sudo cat /var/lib/radarmatrix/backup-health/last-success
sudo cat /var/lib/radarmatrix/backup-health/last-failure 2>/dev/null || true
sudo tail -n 100 /var/log/radarmatrix-cloud-desktop-backup-health.log
```

## Security checklist

- Use a long unique desktop password.
- Prefer SSH tunneling for single-operator access.
- Use a TLS reverse proxy with SSO or an additional access policy for team access.
- Restrict the host firewall to SSH and the reverse-proxy ports.
- Do not expose port 8080 directly to the public internet.
- Do not mount the Docker socket or host root into code-server.
- Do not store API keys in the workspace, shell history, or editor settings.
- Keep the desktop separate from the public Matrix Console static site.
- Treat terminal commands and extensions as operator-controlled actions.
- Keep RADARMatrix approval, audit, and emergency-stop boundaries active.

## Stop without deleting persistent data

```bash
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml down
```

Do not use `docker compose down -v` unless the workspace, settings, and local desktop state may be deleted.
