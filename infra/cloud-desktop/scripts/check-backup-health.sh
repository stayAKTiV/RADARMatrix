#!/usr/bin/env bash
set -Eeuo pipefail

# Health check for RADARMatrix cloud desktop volume backups.
# Configure with environment variables or /etc/radarmatrix/cloud-desktop-backup.conf.

CONFIG_FILE="${RADARMATRIX_BACKUP_CONFIG:-/etc/radarmatrix/cloud-desktop-backup.conf}"
if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$CONFIG_FILE"
fi

BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/radarmatrix-cloud-desktop}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-30}"
HEALTH_STATE_DIR="${HEALTH_STATE_DIR:-/var/lib/radarmatrix/backup-health}"
LOCK_FILE="${HEALTH_LOCK_FILE:-/run/lock/radarmatrix-cloud-desktop-backup-health.lock}"
LOG_TAG="${HEALTH_LOG_TAG:-radarmatrix-cloud-desktop-backup-health}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
ALERT_EMAIL="${ALERT_EMAIL:-}"
DOCKER_BIN="${DOCKER_BIN:-docker}"

VOLUMES=(
  "radarmatrix-cloud-desktop-workspace"
  "radarmatrix-cloud-desktop-config"
  "radarmatrix-cloud-desktop-local"
)

log() {
  printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*" | logger -t "$LOG_TAG" 2>/dev/null || true
  printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

fail() {
  FAILURES+=("$*")
}

alert() {
  local subject="RADARMatrix backup health check failed"
  local body
  body="$1"
  log "ALERT: $body"

  if [[ -n "$ALERT_WEBHOOK_URL" ]]; then
    if command -v curl >/dev/null 2>&1; then
      curl --fail --silent --show-error --max-time 15 \
        -H 'content-type: application/json' \
        --data "$(python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1], "source": "radarmatrix-cloud-desktop-backup-health"}))' "$body" 2>/dev/null || printf '{"text":"backup health check failed"}')" \
        "$ALERT_WEBHOOK_URL" >/dev/null \
        || log "WARNING: webhook alert delivery failed"
    else
      log "WARNING: curl is unavailable; webhook alert was not sent"
    fi
  fi

  if [[ -n "$ALERT_EMAIL" ]]; then
    if command -v mail >/dev/null 2>&1; then
      printf '%s\n' "$body" | mail -s "$subject" "$ALERT_EMAIL" \
        || log "WARNING: email alert delivery failed"
    else
      log "WARNING: mail is unavailable; email alert was not sent"
    fi
  fi
}

[[ "$MAX_AGE_HOURS" =~ ^[0-9]+$ ]] || {
  log "ERROR: MAX_AGE_HOURS must be a non-negative integer"
  exit 2
}
command -v sha256sum >/dev/null 2>&1 || { log "ERROR: sha256sum is required"; exit 2; }
command -v tar >/dev/null 2>&1 || { log "ERROR: tar is required"; exit 2; }
command -v flock >/dev/null 2>&1 || { log "ERROR: flock is required"; exit 2; }

mkdir -p "$HEALTH_STATE_DIR"
chmod 700 "$HEALTH_STATE_DIR"
mkdir -p "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "Another health check is already running; exiting without changes"
  exit 0
fi

FAILURES=()
NOW_EPOCH="$(date +%s)"

if [[ ! -d "$BACKUP_ROOT" ]]; then
  fail "backup root does not exist: $BACKUP_ROOT"
else
  if find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '.incomplete-*' | grep -q .; then
    fail "incomplete backup directory detected"
  fi

  mapfile -t BACKUPS < <(
    find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d \
      -name '20????????T??????Z' -printf '%T@ %p\n' \
      | sort -nr | cut -d' ' -f2-
  )

  if (( ${#BACKUPS[@]} == 0 )); then
    fail "no timestamped backup directory found"
  else
    LATEST="${BACKUPS[0]}"
    LATEST_MTIME="$(stat -c %Y "$LATEST")"
    AGE_SECONDS=$((NOW_EPOCH - LATEST_MTIME))
    MAX_AGE_SECONDS=$((MAX_AGE_HOURS * 3600))

    if (( AGE_SECONDS > MAX_AGE_SECONDS )); then
      fail "latest backup is ${AGE_SECONDS}s old: $LATEST"
    fi

    MANIFEST="$LATEST/SHA256SUMS"
    [[ -f "$MANIFEST" ]] || fail "missing SHA256SUMS: $LATEST"

    for volume in "${VOLUMES[@]}"; do
      archive="$LATEST/${volume}.tar.gz"
      [[ -f "$archive" ]] || fail "missing archive: $archive"
    done

    if [[ -f "$MANIFEST" ]]; then
      if ! (cd "$LATEST" && sha256sum --check SHA256SUMS >/dev/null); then
        fail "SHA-256 verification failed: $LATEST"
      fi
    fi

    for volume in "${VOLUMES[@]}"; do
      archive="$LATEST/${volume}.tar.gz"
      if [[ -f "$archive" ]] && ! tar tzf "$archive" >/dev/null 2>&1; then
        fail "tar integrity check failed: $archive"
      fi
    done

    if [[ -f "$LATEST/MANIFEST.txt" ]]; then
      while IFS= read -r volume; do
        archive="$LATEST/${volume}.tar.gz"
        [[ -s "$archive" ]] || fail "empty archive: $archive"
      done < <(printf '%s\n' "${VOLUMES[@]}")
    fi
  fi
fi

if (( ${#FAILURES[@]} > 0 )); then
  BODY="$(printf '%s; ' "${FAILURES[@]}" | sed 's/; $//')"
  printf '%s\n' "$BODY" > "$HEALTH_STATE_DIR/last-failure"
  alert "$BODY"
  exit 1
fi

printf '%s\n' "$LATEST" > "$HEALTH_STATE_DIR/last-success"
rm -f "$HEALTH_STATE_DIR/last-failure"
log "Backup health check passed: $LATEST"
