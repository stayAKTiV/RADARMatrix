# Cloud desktop troubleshooting

This guide covers the RADARMatrix code-server desktop defined in `infra/cloud-desktop/docker-compose.yml`.

The intended access path is:

```text
Local browser -> SSH tunnel -> server 127.0.0.1:8080 -> cloud-desktop container :8080
```

Keep the desktop bound to loopback. Do not solve a connection problem by publishing port `8080` to `0.0.0.0` unless an authenticated TLS reverse proxy and an explicit firewall policy are already in place.

## Confirm the desktop is running

On the server, from the repository root:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps
```

The `cloud-desktop` service should show `Up` or `running`.

Inspect recent logs:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml logs --tail=200 cloud-desktop
```

If the service repeatedly restarts, inspect the full container state:

```bash
docker inspect radarmatrix-cloud-desktop \
  --format '{{.State.Status}} exit={{.State.ExitCode}} error={{.State.Error}}'
```

## Create the SSH tunnel

Run this on the local computer, not inside the server:

```bash
ssh -N -L 8080:127.0.0.1:8080 USER@SERVER
```

Keep that terminal open. Then open this URL in the local browser:

```text
http://127.0.0.1:8080
```

The first `8080` is the local listening port. The second `8080` is the server-side port.

Use verbose SSH output when the tunnel does not connect:

```bash
ssh -vvv -N -L 8080:127.0.0.1:8080 USER@SERVER
```

A successful tunnel normally includes a message similar to:

```text
Local forwarding listening on 127.0.0.1 port 8080
```

## Local port 8080 is already in use

The most common local error is:

```text
bind [127.0.0.1]:8080: Address already in use
```

Find the process using the local port:

```bash
# Linux
ss -ltnp | grep ':8080'

# macOS
lsof -nP -iTCP:8080 -sTCP:LISTEN
```

Either stop the old process if it is yours, or choose another local port. The local port does not need to match the server port:

```bash
ssh -N -L 18080:127.0.0.1:8080 USER@SERVER
```

Open:

```text
http://127.0.0.1:18080
```

To stop a stale tunnel, find the SSH process:

```bash
ps aux | grep '[s]sh.*127.0.0.1:8080'
```

Terminate only the tunnel process you recognize:

```bash
kill PID
```

Use `kill -9 PID` only if the normal termination does not work.

## Server port 8080 is already in use

Check the configured host port in the server environment:

```bash
grep '^CLOUD_DESKTOP_PORT=' infra/cloud-desktop/.env
```

Inspect the server-side listener:

```bash
sudo ss -ltnp | grep ':8080'
```

Check Docker containers using published ports:

```bash
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}'
```

If another service owns the port, choose a different cloud desktop host port:

```text
CLOUD_DESKTOP_PORT=18080
```

Recreate the desktop service:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml \
  up -d --force-recreate
```

Then tunnel to the new server port:

```bash
ssh -N -L 18080:127.0.0.1:18080 USER@SERVER
```

Open:

```text
http://127.0.0.1:18080
```

Do not change only the SSH command if the server-side port is occupied. The Compose port must also change.

## The SSH tunnel opens, but the browser refuses the connection

Test the desktop from inside the server:

```bash
curl -I http://127.0.0.1:8080
```

If this fails, the issue is between Docker and the server listener. Check:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps

docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml logs --tail=200 cloud-desktop
```

If the server-local curl works but the local browser fails, verify the tunnel process and local port:

```bash
# On the local computer
curl -I http://127.0.0.1:8080
```

If the local curl fails, restart the tunnel with verbose output:

```bash
ssh -vvv -N -L 8080:127.0.0.1:8080 USER@SERVER
```

## The tunnel reports `channel open failed: connect failed`

This usually means SSH connected to the server, but the server could not reach its destination port.

Confirm the destination is loopback and the port matches Compose:

```bash
sudo ss -ltnp | grep ':8080'
curl -I http://127.0.0.1:8080
```

Use an explicit loopback destination in the tunnel:

```bash
ssh -N -L 8080:127.0.0.1:8080 USER@SERVER
```

Do not use the Docker service name from the local computer. `cloud-desktop` is resolvable only inside the Docker network.

## The server uses a different desktop port

If `.env` contains:

```text
CLOUD_DESKTOP_PORT=18080
```

The correct tunnel is:

```bash
ssh -N -L 8080:127.0.0.1:18080 USER@SERVER
```

The local browser still uses:

```text
http://127.0.0.1:8080
```

The two ports are independent:

```text
local 8080 -> server 18080 -> container 8080
```

## SSH connects but port forwarding is denied

A server may disable TCP forwarding in `/etc/ssh/sshd_config`. Check the effective setting:

```bash
sudo sshd -T | grep allowtcpforwarding
```

The expected value is:

```text
allowtcpforwarding yes
```

If you change SSH configuration, validate it before restarting:

```bash
sudo sshd -t
sudo systemctl reload ssh
```

Use the narrowest user and key permissions possible. Do not enable broad forwarding for accounts that do not need it.

## Password or login problems in code-server

The Compose file requires `CLOUD_DESKTOP_PASSWORD`:

```bash
grep '^CLOUD_DESKTOP_PASSWORD=' infra/cloud-desktop/.env
```

If the variable is missing, Compose should fail before starting the service. If the password was changed, recreate the container:

```bash
docker compose \
  --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml \
  up -d --force-recreate
```

Use a long, unique password. Do not put it in a Git commit, shell command that will be stored in history, or public reverse-proxy configuration.

## The shared Docker network is missing

The cloud desktop Compose file expects the network created by the persistent cloud-server stack:

```text
radarmatrix-internal
```

Check for it:

```bash
docker network inspect radarmatrix-internal
```

If it does not exist, start the cloud-server stack first:

```bash
docker compose \
  --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml \
  up -d --build
```

Then start the cloud desktop.

Do not create a different network name unless the Compose configuration is updated consistently.

## The workspace is empty after restart

Check that the named volume exists:

```bash
docker volume inspect radarmatrix-cloud-desktop-workspace
```

List the workspace from a temporary container:

```bash
docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/workspace:ro \
  alpine:3.20 ls -la /workspace
```

Do not run `docker compose down -v`. That deletes the workspace, editor settings, and local state volumes.

If the volume was deleted, restore the latest backup:

```bash
docker run --rm \
  -v radarmatrix-cloud-desktop-workspace:/workspace \
  -v "$PWD/backups":/backup \
  alpine:3.20 \
  tar xzf /backup/radarmatrix-cloud-desktop-YYYYMMDDTHHMMSSZ.tgz -C /workspace
```

Replace the archive name with the actual backup file.

## The desktop is slow or the browser disconnects

Inspect resource usage:

```bash
docker stats radarmatrix-cloud-desktop
free -h
df -h
```

Check for a full persistent volume:

```bash
docker system df
sudo du -sh /var/lib/docker/volumes/radarmatrix-cloud-desktop-workspace/_data 2>/dev/null || true
```

Large `node_modules`, build outputs, model files, and logs can consume disk. Remove only files that are known to be disposable. Do not delete RADARMatrix source, RAG sources, memory, or audit data without a backup.

If the browser connection drops, inspect container logs and the SSH connection. A sleeping laptop, changed network, or VPN transition can terminate an SSH tunnel without stopping the server container.

## Safe recovery sequence

Use this order when the cause is unclear:

```bash
# 1. Check server resources
free -h
df -h

# 2. Check container state
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps

# 3. Read recent logs
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml logs --tail=200 cloud-desktop

# 4. Confirm the server-local listener
curl -I http://127.0.0.1:${CLOUD_DESKTOP_PORT:-8080}

# 5. Recreate only the desktop service if configuration changed
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml up -d --force-recreate

# 6. Reopen a fresh local SSH tunnel
ssh -N -L 8080:127.0.0.1:${CLOUD_DESKTOP_PORT:-8080} USER@SERVER
```

Do not remove volumes, disable authentication, publish the port publicly, or mount the Docker socket as a first troubleshooting step.
