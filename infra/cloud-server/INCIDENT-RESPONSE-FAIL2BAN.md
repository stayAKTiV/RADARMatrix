# Fail2ban incident response runbook

This runbook covers unauthorized access attempts and brute-force activity detected by Fail2ban on the RADARMatrix persistent cloud server.

It applies to the SSH jail and can be extended to reverse-proxy jails after their logs and false-positive behavior have been validated.

The default SSH policy is:

```text
maxretry = 5
findtime = 10m
bantime = 1h
```

A Fail2ban ban is a containment signal. It proves that a source crossed the configured threshold. It does not prove that an account was compromised, and an unbanned source does not prove that the server is safe.

## Response objectives

The responder should:

1. Confirm whether the event is a brute-force attempt, a false positive, or a successful unauthorized login.
2. Preserve relevant evidence before logs rotate.
3. Contain the source and protect valid operator access.
4. Rotate credentials when compromise is possible.
5. Check application, Docker, backup, and connector activity for secondary impact.
6. Restore from a known-good state when host integrity cannot be established.
7. Record the incident and improve detection or access controls.

Do not immediately unban an address just because an operator is unable to connect. Confirm the source address, operator identity, and safe access path first.

## Severity classification

| Severity | Example | Initial action |
|---|---|---|
| Low | Isolated failed SSH attempts from one unknown address; no successful login | Preserve logs, confirm ban, monitor |
| Medium | Repeated bans, distributed sources, targeted usernames, or attempts against multiple services | Tighten SSH access, review accounts and public ports, rotate exposed credentials |
| High | Successful login from an unrecognized source, new SSH key, privilege escalation, unexpected container or file changes | Isolate host, preserve evidence, rotate credentials, rebuild or restore from verified data |
| Critical | Evidence of data theft, destructive commands, ransomware, secret exposure, or persistence | Disconnect public traffic, preserve host evidence, invoke full security incident process |

## Phase 1: Confirm the alert

Record the alert before changing the system:

- UTC timestamp.
- Source IP address or addresses.
- Fail2ban jail name.
- Banned and unbanned timestamps.
- Target username, if present.
- Server hostname and public IP.
- Responder and incident identifier.
- Alert source, such as webhook, syslog, or monitoring system.

Check Fail2ban status:

```bash
sudo fail2ban-client status
sudo fail2ban-client status sshd
```

Inspect the current ban list:

```bash
sudo fail2ban-client get sshd banip
```

Check active firewall rules:

```bash
sudo ufw status numbered
sudo iptables -S 2>/dev/null | sed -n '1,220p'
sudo nft list ruleset 2>/dev/null | sed -n '1,260p'
```

Check the relevant authentication logs:

```bash
sudo journalctl -u ssh --since '2 hours ago' --no-pager
sudo journalctl -u fail2ban --since '2 hours ago' --no-pager
sudo journalctl _SYSTEMD_UNIT=sshd.service --since '2 hours ago' --no-pager
```

On systems using files instead of systemd journal:

```bash
sudo grep -E 'Failed|Invalid user|Accepted|session opened|sudo:' \
  /var/log/auth.log | tail -n 300
```

Search for the source address without assuming it is malicious:

```bash
SOURCE_IP='203.0.113.10'
sudo journalctl --since '24 hours ago' --no-pager | grep -F -- "$SOURCE_IP" | tail -n 300
```

Do not paste authentication logs containing usernames, public IPs, or other operational data into public channels.

## Phase 2: Determine whether access succeeded

Look for successful SSH authentication from the source address:

```bash
sudo journalctl -u ssh --since '24 hours ago' --no-pager \
  | grep -E 'Accepted|session opened|sudo:'
```

Check active sessions and recent logins:

```bash
who
w
last -Fai | head -n 40
lastb -Fai 2>/dev/null | head -n 40
```

Look for newly added keys or accounts:

```bash
sudo find /root /home -path '*/.ssh/authorized_keys' -type f \
  -printf '%m %u:%g %p\n'
getent passwd | cut -d: -f1,3,6
sudo find /etc/sudoers.d -maxdepth 1 -type f -printf '%TY-%Tm-%Td %TH:%TM %u:%g %p\n' | sort
```

Check for unexpected privilege or persistence changes:

```bash
sudo systemctl list-unit-files --state=enabled
sudo systemctl list-timers --all
sudo crontab -l 2>/dev/null || true
for user in $(getent passwd | awk -F: '$3 >= 1000 && $7 !~ /(nologin|false)$/ {print $1}'); do
  sudo crontab -u "$user" -l 2>/dev/null || true
done
```

Interpretation:

- `Failed password`, `Invalid user`, and `authentication failure` indicate attempts.
- `Accepted publickey` or `Accepted password` indicates successful authentication.
- A successful login from an unknown source is a high-severity event even if no further activity is visible.
- A public-key login can be legitimate or unauthorized. Match the key fingerprint to the operator inventory.

List authorized-key fingerprints without printing private key material:

```bash
sudo find /home /root -path '*/.ssh/authorized_keys' -type f -print0 \
  | while IFS= read -r -d '' file; do
      echo "--- $file"
      sudo ssh-keygen -lf "$file" 2>/dev/null || true
    done
```

## Phase 3: Contain the source safely

If the source is clearly hostile and not a trusted operator, ban it immediately:

```bash
SOURCE_IP='203.0.113.10'
sudo fail2ban-client set sshd banip "$SOURCE_IP"
```

Add a temporary UFW deny rule when a longer firewall-level block is required:

```bash
sudo ufw deny from "$SOURCE_IP" to any comment 'temporary incident block'
sudo ufw status numbered
```

Record the rule number. Remove it only after the incident owner approves:

```bash
sudo ufw status numbered
sudo ufw delete RULE_NUMBER
```

If the attack is distributed, restrict SSH to the trusted administration network instead of chasing individual IPs:

```bash
sudo ufw delete allow 22/tcp
sudo ufw allow from ADMIN_CIDR to any port 22 proto tcp comment 'restricted SSH administration'
```

Before applying a restricted SSH rule, confirm that the responder has a session from the allowed network or an independent provider console path.

Temporarily disable public reverse-proxy access if the incident affects application authentication:

```bash
sudo ufw delete allow 443/tcp
```

Do this only with an approved outage decision and a confirmed recovery path. Keep SSH access available for responders.

## Phase 4: Preserve evidence

Preserve volatile and short-retention evidence before restarting or rebuilding:

```bash
EVIDENCE_DIR="/var/backups/radarmatrix-incident-$(date -u +%Y%m%dT%H%M%SZ)"
sudo install -d -m 700 "$EVIDENCE_DIR"

sudo journalctl --since '72 hours ago' --no-pager \
  | sudo tee "$EVIDENCE_DIR/journal-72h.txt" >/dev/null
sudo journalctl -u ssh --since '72 hours ago' --no-pager \
  | sudo tee "$EVIDENCE_DIR/ssh-72h.txt" >/dev/null
sudo journalctl -u fail2ban --since '72 hours ago' --no-pager \
  | sudo tee "$EVIDENCE_DIR/fail2ban-72h.txt" >/dev/null
sudo fail2ban-client status sshd \
  | sudo tee "$EVIDENCE_DIR/fail2ban-sshd-status.txt" >/dev/null
sudo ufw status numbered \
  | sudo tee "$EVIDENCE_DIR/ufw-status.txt" >/dev/null
sudo docker ps -a \
  | sudo tee "$EVIDENCE_DIR/docker-containers.txt" >/dev/null
sudo docker events --since 72h --until 0s \
  | sudo tee "$EVIDENCE_DIR/docker-events.txt" >/dev/null || true
```

Capture file metadata without copying secrets unnecessarily:

```bash
sudo find /etc/ssh /etc/fail2ban /etc/ufw /etc/systemd/system \
  -xdev -type f -printf '%TY-%Tm-%Td %TH:%TM:%TS %m %u:%g %p\n' \
  | sort | sudo tee "$EVIDENCE_DIR/system-file-metadata.txt" >/dev/null
```

Hash the evidence bundle:

```bash
sudo find "$EVIDENCE_DIR" -type f -exec sha256sum {} + \
  | sudo tee "$EVIDENCE_DIR/SHA256SUMS" >/dev/null
sudo chmod -R go-rwx "$EVIDENCE_DIR"
```

Do not upload raw authentication logs to a third-party service unless the incident policy permits it. Redact credentials, tokens, private paths, and personal data before sharing.

## Phase 5: Protect credentials

If successful access, key exposure, or host tampering is possible, rotate credentials from a clean trusted computer:

- SSH keys for all operators.
- Code-server password.
- Open WebUI administrator credentials.
- GitHub deploy keys and tokens.
- Render, Cloudflare, Supabase, and LLM provider credentials.
- Database service-role keys.
- Backup webhook URLs.
- TLS certificates and private keys if exposed.
- Any secrets that were present in the affected host environment.

Disable the affected key before installing replacements:

```bash
sudoedit /home/radarops/.ssh/authorized_keys
sudo chmod 600 /home/radarops/.ssh/authorized_keys
sudo chown radarops:radarops /home/radarops/.ssh/authorized_keys
```

Do not rotate credentials from the potentially compromised host. Use a clean administrative device or provider console.

## Phase 6: Inspect Docker and application activity

Check for unexpected images, containers, mounts, and published ports:

```bash
sudo docker ps -a --no-trunc
sudo docker images --digests
sudo docker volume ls
sudo docker network ls
sudo docker inspect $(sudo docker ps -aq) 2>/dev/null \
  | grep -E 'Privileged|Binds|Source|Destination|HostPort|NetworkMode' \
  | head -n 300
sudo ss -ltnp
```

Compare against the expected service model:

```text
127.0.0.1:3000  Open WebUI
127.0.0.1:4173  RADARMatrix runtime
127.0.0.1:8080  code-server cloud desktop
Docker internal network only  Ollama
```

Review recent Compose and deployment changes:

```bash
cd /opt/radarmatrix/RADARMatrix
sudo git status --short
sudo git log --oneline --decorate -n 20
sudo find infra /etc/radarmatrix -type f -printf '%TY-%Tm-%Td %TH:%TM:%TS %u:%g %p\n' | sort -r | head -n 100
```

Check runtime and backup logs:

```bash
sudo docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml logs --since=24h
sudo tail -n 300 /var/log/radarmatrix-cloud-desktop-backup.log
sudo tail -n 300 /var/log/radarmatrix-cloud-desktop-backup-health.log
```

If you find an unknown container, image, mount, published port, scheduled task, or modified deployment file, escalate to high severity and avoid treating the host as trusted.

## Phase 7: Decide whether to rebuild

Rebuild on a clean server when any of the following is true:

- An unknown account or SSH key was added.
- A privileged command was executed by an unknown session.
- Secrets may have been read from the host.
- Unknown software, container, systemd unit, cron job, or kernel module was installed.
- Logs are missing or cannot establish a trustworthy timeline.
- The attacker had root or Docker-group access.

A Fail2ban ban with only failed authentication attempts does not by itself require a rebuild. Continue monitoring and tighten SSH exposure when the event is isolated.

If rebuilding:

1. Preserve the evidence directory.
2. Isolate the old server from public traffic.
3. Provision a clean persistent server.
4. Apply the security hardening guide.
5. Install Docker and the required Compose files.
6. Restore only verified data from a backup that predates the suspected compromise.
7. Do not restore compromised configuration, scripts, credentials, or unknown binaries without review.
8. Rotate all potentially exposed credentials.
9. Validate the new server through SSH, firewall, container, runtime, desktop, and backup checks.
10. Update DNS or the reverse proxy only after validation.

Use [`DISASTER-RECOVERY.md`](DISASTER-RECOVERY.md) for volume restoration and rollback procedures.

## Phase 8: Validate after containment or recovery

Confirm Fail2ban is active:

```bash
sudo systemctl is-enabled fail2ban
sudo systemctl is-active fail2ban
sudo fail2ban-client status sshd
```

Confirm SSH hardening:

```bash
sudo sshd -t
sudo sshd -T | grep -E \
  'permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|allowusers|allowtcpforwarding'
```

Confirm firewall and listener state:

```bash
sudo ufw status verbose
sudo ss -ltnp
sudo docker ps --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}'
```

Confirm application health through loopback:

```bash
curl -fsS http://127.0.0.1:4173/api/health
curl -I http://127.0.0.1:8080
```

Confirm backup health:

```bash
sudo /opt/radarmatrix/RADARMatrix/infra/cloud-desktop/scripts/check-backup-health.sh
```

From a clean external system, scan only the approved public surface:

```bash
nmap -Pn -sT -p 22,80,443 SERVER
```

Ports `3000`, `4173`, `8080`, and `11434` must not be publicly reachable.

## False-positive handling

If a trusted operator was banned:

1. Confirm the source address and operator identity out of band.
2. Check whether the operator used the expected SSH key.
3. Confirm that failed attempts were caused by a stale key, wrong username, or client configuration.
4. Do not broadly lower `maxretry` or disable the jail.
5. Add the trusted source to a narrowly scoped Fail2ban ignore list only after approval.

Example:

```bash
sudo tee /etc/fail2ban/jail.d/00-radarmatrix-allowlist.local >/dev/null <<'EOF'
[DEFAULT]
ignoreip = 198.51.100.0/24
EOF
sudo fail2ban-client reload
```

Use an allowlist only for a controlled administration network. Never allowlist an address merely because it was convenient during a failed login.

## Closure checklist

Close the incident only when applicable items are complete:

- [ ] Alert timestamp, source, jail, and severity recorded.
- [ ] Successful versus failed authentication determined.
- [ ] Fail2ban and authentication logs preserved.
- [ ] Current bans and firewall rules recorded.
- [ ] Unknown sessions, accounts, keys, timers, and cron jobs checked.
- [ ] Docker containers, images, mounts, ports, and networks reviewed.
- [ ] Credentials rotated where exposure was possible.
- [ ] Host rebuild decision recorded.
- [ ] Verified backup timestamp selected if restoration occurred.
- [ ] Firewall and SSH hardening validated.
- [ ] Public-port scan completed.
- [ ] RADARMatrix runtime and cloud desktop health checks passed.
- [ ] Backup and webhook health checks passed.
- [ ] Evidence and incident records stored securely.
- [ ] Fail2ban thresholds or allowlists adjusted only with justification.
- [ ] Follow-up actions assigned an owner and due date.

## Post-incident improvements

After closure, consider:

- Restricting SSH to a trusted CIDR or VPN.
- Enforcing hardware-backed SSH keys.
- Adding MFA at the bastion, reverse proxy, or identity-provider layer.
- Adding a separate Fail2ban jail for validated reverse-proxy authentication failures.
- Sending Fail2ban and backup-health alerts to an independent monitoring destination.
- Testing replacement-server recovery and credential rotation.
- Pinning container image versions and recording digests.
- Reviewing whether the cloud desktop should be reachable only through SSH tunnels.
- Measuring and reducing the public attack surface with scheduled port scans.
