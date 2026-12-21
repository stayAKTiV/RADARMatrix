#!/usr/bin/env bash
set -Eeuo pipefail

# Daily backup for the RADARMatrix cloud desktop volumes.
# Configure with environment variables or /etc/radarmatrix/cloud-desktop-backup.conf.

CONFIG_FILE="${RADARMATRIX_BACKUP_CONFIG:-/etc/radarmatrix/cloud-desktop-backup.conf}"
if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$CONFIG_FILE"
fi

BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/radarmatrix-cloud-desktop}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
LOCK_FILE="${LOCK_FILE:-/run/lock/radarmatrix-cloud-desktop-backup.lock}"
LOG_TAG="${LOG_TAG:-radarmatrix-cloud-desktop-backup}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
VERIFY_ARCHIVES="${VERIFY_ARCHIVES:-1}"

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
  log "ERROR: $*"
  exit 1
}

[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || fail "RETENTION_DAYS must be a non-negative integer"
command -v "$DOCKER_BIN" >/dev/null 2>&1 || fail "Docker executable not found: $DOCKER_BIN"
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required"
command -v flock >/dev/null 2>&1 || fail "flock is required"

mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"
mkdir -p "$(dirname "$LOCK_FILE")"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "Another backup is already running; exiting without changes"
  exit 0
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$STAMP"
TEMP_DEST="$BACKUP_ROOT/.incomplete-$STAMP"

cleanup() {
  status=$?
  if [[ "$status" -ne 0 && -d "$TEMP_DEST" ]]; then
    log "Removing incomplete backup directory: $TEMP_DEST"
    rm -rf "$TEMP_DEST"
  fi
  exit "$status"
}
trap cleanup EXIT

if [[ -e "$DEST" || -e "$TEMP_DEST" ]]; then
  fail "Backup destination already exists for timestamp $STAMP"
fi

mkdir -m 700 "$TEMP_DEST"
log "Starting backup into $DEST"

for volume in "${VOLUMES[@]}"; do
  "$DOCKER_BIN" volume inspect "$volume" >/dev/null 2>&1 \
    || fail "Docker volume does not exist: $volume"

  archive="$TEMP_DEST/${volume}.tar.gz"
  log "Archiving $volume"
  "$DOCKER_BIN" run --rm \
    -v "$volume":/source:ro \
    -v "$TEMP_DEST":/backup \
    alpine:3.20 \
    tar czf "/backup/${volume}.tar.gz" -C /source .

done

log "Writing SHA-256 manifest"
(
  cd "$TEMP_DEST"
  sha256sum -- *.tar.gz > SHA256SUMS
  find . -maxdepth 1 -type f -printf '%f %s bytes\n' | sort > MANIFEST.txt
)

log "Verifying SHA-256 manifest"
(
  cd "$TEMP_DEST"
  sha256sum --check SHA256SUMS
)

if [[ "$VERIFY_ARCHIVES" == "1" ]]; then
  log "Verifying tar archive integrity"
  for archive in "$TEMP_DEST"/*.tar.gz; do
    "$DOCKER_BIN" run --rm \
      -v "$TEMP_DEST":/backup:ro \
      alpine:3.20 \
      tar tzf "/backup/$(basename "$archive")" >/dev/null
  done
fi

mv "$TEMP_DEST" "$DEST"
chmod 700 "$DEST"
log "Backup verified and committed: $DEST"

if (( RETENTION_DAYS >= 0 )); then
  log "Applying retention: keeping $RETENTION_DAYS days"
  find "$BACKUP_ROOT" \
    -mindepth 1 -maxdepth 1 \
    -type d -name '20????????T??????Z' \
    -mtime "+$RETENTION_DAYS" \
    -print -exec rm -rf -- {} +
fi

log "Backup completed successfully"
trap - EXIT
