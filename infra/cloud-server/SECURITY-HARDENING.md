# RADARMatrix cloud server and desktop security hardening

This guide hardens the persistent Ubuntu server that runs:

- Ollama.
- Open WebUI.
- The RADARMatrix governed runtime.
- The RADARMatrix persistent cloud desktop.
- Backup and health-check jobs.

The intended network model is:

```text
Internet
   |
   | SSH and, only when configured, authenticated TLS reverse proxy
   v
Ubuntu host firewall
   |
   +-- 127.0.0.1:3000  Open WebUI through SSH tunnel or reverse proxy
   +-- 127.0.0.1:4173  RADARMatrix runtime through SSH tunnel or reverse proxy
   +-- 127.0.0.1:8080  code-server cloud desktop through SSH tunnel or reverse proxy
   +-- Docker bridge   Ollama and service-to-service traffic only
```

Ollama must not be publicly exposed. The cloud desktop must not be publicly exposed without a TLS reverse proxy and an additional authentication layer. The RADARMatrix runtime must remain fail-closed until production authentication and durable storage are configured.

## Security priorities

Apply controls in this order:

1. Preserve administrative access while changing the firewall.
2. Use SSH keys and disable password-based SSH login.
3. Expose only required public ports.
4. Keep application services on loopback or the private Docker network.
5. Run containers without unnecessary privileges or host mounts.
6. Protect `.env` files, backup archives, and webhook URLs.
7. Apply security updates and monitor authentication and service failures.
8. Test restore, emergency-stop, and rollback procedures.

Do not apply a firewall policy from a disconnected session without an independent recovery path through the cloud provider console.

## Baseline server setup

Use a dedicated non-root operator account:

```bash
sudo adduser radarops
sudo usermod -aG sudo,docker radarops
sudo install -d -m 700 /home/radarops/.ssh
sudo cp ~/.ssh/authorized_keys /home/radarops/.ssh/authorized_keys
sudo chown -R radarops:radarops /home/radarops/.ssh
sudo chmod 600 /home/radarops/.ssh/authorized_keys
```

The `docker` group grants root-equivalent control on the host. Add only trusted operators. For higher assurance, use rootless Docker or a narrowly controlled deployment account and keep interactive Docker administration restricted.

Set the server timezone to UTC for consistent backup and audit timestamps:

```bash
sudo timedatectl set-timezone UTC
timedatectl status
```

Apply operating-system updates before installing the stack:

```bash
sudo apt-get update
sudo apt-get full-upgrade -y
sudo apt-get install -y \
  ca-certificates curl git ufw fail2ban unattended-upgrades \
  auditd apparmor apparmor-utils jq
```

Reboot when the kernel or core libraries require it:

```bash
sudo reboot
```

## SSH hardening

Create a drop-in configuration rather than editing the vendor file directly:

```bash
sudo install -d -m 755 /etc/ssh/sshd_config.d
sudo tee /etc/ssh/sshd_config.d/90-radarmatrix-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
MaxAuthTries 3
LoginGraceTime 20
AllowUsers radarops
X11Forwarding no
AllowAgentForwarding no
PermitTunnel no
ClientAliveInterval 300
ClientAliveCountMax 2
AllowTcpForwarding local
EOF
```

The `AllowTcpForwarding local` setting supports the SSH tunnels used for Open WebUI and code-server without enabling remote forwarding. If a different operator account is used, replace `radarops` before reloading SSH.

Validate and reload without closing the current administrative session:

```bash
sudo sshd -t
sudo systemctl reload ssh
```

Open a second terminal and verify key-based login before ending the first session:

```bash
ssh -o PreferredAuthentications=publickey radarops@SERVER
```

Check the effective settings:

```bash
sudo sshd -T | grep -E \
  'permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|maxauthtries|allowusers|allowtcpforwarding'
```

Use provider-level console recovery if the SSH configuration prevents access. Do not remove the current known-good key until the replacement key has been tested.

## Firewall rollout with UFW

The default policy should deny unsolicited inbound traffic and allow outbound traffic:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
```

Allow SSH before enabling the firewall. Restrict it to a trusted admin CIDR when one is available:

```bash
# Broad bootstrap rule. Replace with a trusted CIDR before production activation.
sudo ufw allow 22/tcp comment 'SSH bootstrap'

# Example restricted rule:
# sudo ufw delete allow 22/tcp
# sudo ufw allow from ADMIN_CIDR to any port 22 proto tcp comment 'SSH admin network'
```

If a reverse proxy is installed on the host, allow only HTTPS publicly:

```bash
sudo ufw allow 443/tcp comment 'TLS reverse proxy'
```

Allow HTTP only when it is needed for certificate issuance or HTTP-to-HTTPS redirect:

```bash
sudo ufw allow 80/tcp comment 'ACME and HTTPS redirect'
```

Do not open these ports publicly:

```text
11434  Ollama
3000   Open WebUI loopback service
4173   RADARMatrix runtime loopback service
8080   code-server cloud desktop loopback service
```

Enable and inspect the firewall:

```bash
sudo ufw logging medium
sudo ufw enable
sudo ufw status numbered
sudo ufw status verbose
```

Check the effective kernel firewall rules if required:

```bash
sudo ufw show raw | sed -n '1,220p'
```

UFW controls traffic to published host ports. Docker can install its own forwarding rules, so also verify Docker port bindings and do not publish service ports on `0.0.0.0`.

## Docker exposure and network controls

Inspect published ports:

```bash
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}'
```

Expected bindings from the supplied Compose files are loopback-only:

```text
127.0.0.1:3000 -> Open WebUI
127.0.0.1:4173 -> RADARMatrix runtime
127.0.0.1:8080 -> cloud desktop
```

Ollama should use Docker `expose` or an internal network only. It should not have a public host port.

Inspect the internal network:

```bash
docker network inspect radarmatrix-internal
```

Do not add the following to the cloud desktop or runtime services:

- `privileged: true`.
- `/var/run/docker.sock` mounts.
- Host root filesystem mounts.
- Host `/etc`, `/home`, or SSH directories.
- Unrestricted `network_mode: host`.
- Unnecessary Linux capabilities.

The cloud desktop configuration already uses `no-new-privileges`, drops capabilities, binds the host port to loopback, and avoids the Docker socket. Keep those controls in place.

Review image provenance and versions:

```bash
docker image ls

docker compose config
```

Mutable image tags such as `latest` and `main` should be pinned to validated versions for production. Pull and upgrade images during a maintenance window, then run the full test and health-check sequence.

## Reverse proxy requirements

If remote browser access is required, place Open WebUI, the RADARMatrix runtime, and code-server behind a TLS reverse proxy. The proxy should provide:

- HTTPS with a valid certificate.
- Strong authentication or SSO.
- Rate limiting.
- Access logging without request bodies or credentials.
- Secure headers.
- WebSocket support for code-server and Open WebUI where required.
- Separate hostnames or paths for each service.
- A restricted allowlist for operators when possible.

Do not proxy Ollama directly. Route only authenticated application traffic to the services bound to loopback.

Example host-to-service mapping:

```text
console.example.com  -> Render static site or Matrix Console
webui.example.com    -> 127.0.0.1:3000
api.example.com      -> 127.0.0.1:4173
ide.example.com      -> 127.0.0.1:8080
```

Use separate authentication policies for the IDE and Open WebUI. A code-server login alone should not be treated as authorization for production mutations or MCP tools.

## Application configuration

Keep deployment secrets outside Git:

```bash
sudo chmod 600 /opt/radarmatrix/RADARMatrix/infra/cloud-server/.env
sudo chmod 600 /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/.env
sudo chmod 600 /etc/radarmatrix/cloud-desktop-backup.conf
```

Check for accidental world-readable files:

```bash
sudo find /opt/radarmatrix /etc/radarmatrix -type f \
  \( -name '.env' -o -name '*.key' -o -name '*.pem' \) \
  -printf '%m %u:%g %p\n'
```

Use production values for:

- `RADARMATRIX_RUNTIME_MODE=production`.
- A non-default `RADARMATRIX_CALLER_ID`.
- A specific workspace identifier.
- Durable storage configuration.
- A secure code-server password.
- A confirmed Ollama model and embedding model.

Do not enable mutations until authentication, workspace authorization, approval gates, audit storage, and emergency-stop behavior have been tested.

The local Ollama adapter intentionally restricts file access to its workspace and does not expose arbitrary shell execution. Do not add shell or host-control tools to the agent runtime without a separate authorization and sandbox design.

## Secrets and credential handling

Use a secret manager or protected server-side files for:

- Code-server password.
- Open WebUI administrator setup.
- Supabase service-role key.
- GitHub tokens or deploy keys.
- Render or Cloudflare tokens.
- LLM provider API keys.
- Backup webhook URLs.
- TLS private keys.

Never place secrets in:

- Git commits.
- Docker image layers.
- Compose files.
- Frontend environment variables.
- Shell history.
- Chat prompts.
- Backup filenames.
- Logs or screenshots.

Rotate credentials after a suspected incident and after transferring operational ownership.

## Backup and recovery protection

Protect the backup root:

```bash
sudo install -d -m 700 /var/backups/radarmatrix-cloud-desktop
sudo chown root:root /var/backups/radarmatrix-cloud-desktop
```

The backup script should run as root or as a user with the minimum Docker and filesystem permissions required. Keep backup archives unreadable by ordinary users because the workspace can contain private source and operational data.

Use encrypted off-host copies. Verify the `SHA256SUMS` manifest after transfer and before restoration. Do not treat a local backup on the same server as disaster protection.

Protect health-check webhook configuration:

```bash
sudo chmod 600 /etc/radarmatrix/cloud-desktop-backup.conf
```

The backup health checker should alert on stale backups, missing archives, checksum failures, incomplete directories, and tar corruption. Test the local webhook harness after changing alert configuration.

## System service and process controls

Enable automatic security updates:

```bash
sudo dpkg-reconfigure --priority=low unattended-upgrades
sudo systemctl enable --now unattended-upgrades
```

Check service state:

```bash
systemctl --failed
systemctl status docker --no-pager
systemctl status cron --no-pager || systemctl status crond --no-pager
```

Use restart policies in Compose, but do not treat automatic restarts as health. Review logs and health checks after every restart.

Keep the server time synchronized:

```bash
timedatectl show -p NTPSynchronized --value
```

## Fail2ban

Enable an SSH jail after confirming SSH logging is available:

```bash
sudo tee /etc/fail2ban/jail.d/sshd-radarmatrix.local >/dev/null <<'EOF'
[sshd]
enabled = true
port = ssh
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF

sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

If a reverse proxy is public, add a separate jail only after its log format and false-positive behavior have been tested. Do not ban all application failures indiscriminately; this can hide incidents and block legitimate operators.

## Kernel and filesystem controls

Apply conservative network hardening after testing the server workload:

```bash
sudo tee /etc/sysctl.d/99-radarmatrix-network.conf >/dev/null <<'EOF'
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.conf.default.accept_source_route = 0
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
EOF

sudo sysctl --system
```

Do not disable IPv6 blindly. Either configure IPv6 firewall rules and service bindings or disable it deliberately with a documented rollback plan. A service bound to IPv4 loopback may still be exposed over an IPv6 wildcard if its configuration is changed carelessly.

Use AppArmor where profiles are available. Keep Docker's default security profile active and review denials before changing policy:

```bash
sudo aa-status
sudo journalctl -k | grep -i apparmor | tail -n 100
```

## Logging and monitoring

Monitor at minimum:

- SSH authentication failures.
- UFW blocks.
- Docker daemon failures.
- Container restarts.
- Cloud desktop health.
- RADARMatrix runtime health.
- Ollama availability.
- Backup freshness and checksum status.
- Disk space and inode exhaustion.
- Unexpected changes to Compose files and `.env` files.

Useful commands:

```bash
sudo journalctl -u ssh --since '24 hours ago' --no-pager
sudo journalctl -k --since '24 hours ago' --no-pager | grep -i 'UFW\|DROP\|REJECT'
docker events --since 1h
docker stats --no-stream
sudo df -h
sudo df -ih
```

Do not log prompts, model responses, credentials, editor contents, or webhook URLs. Keep audit metadata such as caller, workspace, request ID, decision, and outcome where the runtime design requires it.

## Verification checklist

Run after initial hardening and after major changes:

```bash
# SSH configuration
sudo sshd -t
sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication|allowtcpforwarding'

# Firewall
sudo ufw status verbose
sudo ufw status numbered

# Published ports
docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}'
sudo ss -ltnp

# Containers and networks
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml ps
docker compose --env-file infra/cloud-desktop/.env \
  -f infra/cloud-desktop/docker-compose.yml ps
docker network inspect radarmatrix-internal

# Application health
curl -fsS http://127.0.0.1:4173/api/health
curl -I http://127.0.0.1:8080

# Backup health
sudo /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/check-backup-health.sh
```

From a separate external machine, scan only the approved public surface:

```bash
nmap -Pn -sT -p 22,80,443 SERVER
```

The expected result is SSH plus the explicitly approved reverse-proxy ports. Ports `3000`, `4173`, `8080`, and `11434` should not appear as public listeners.

## Change and incident discipline

Before changes:

- Record the current firewall rules.
- Confirm a second SSH session or provider console is available.
- Back up Compose files and protected configuration.
- Confirm the latest verified volume backup.

After changes:

- Validate SSH access.
- Validate firewall state.
- Validate loopback bindings.
- Validate container health.
- Validate backup health.
- Check logs for unexpected denials or restarts.

If a security incident is suspected, isolate first, preserve evidence, rotate secrets, rebuild from a clean base, and restore only verified data. Do not use a backup restore as a substitute for credential rotation or host investigation.
