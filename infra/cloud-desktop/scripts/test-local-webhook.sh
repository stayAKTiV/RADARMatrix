#!/usr/bin/env bash
set -Eeuo pipefail

# Test the backup health check's webhook path without an external endpoint.
# The test starts a temporary localhost receiver, simulates a missing backup,
# captures the JSON alert, and verifies the receiver returned HTTP 204.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HEALTH_SCRIPT="$SCRIPT_DIR/check-backup-health.sh"
TMP_DIR="$(mktemp -d -t radarmatrix-webhook-test.XXXXXX)"
SERVER_SCRIPT="$TMP_DIR/server.mjs"
PORT_FILE="$TMP_DIR/port"
RESPONSE_LOG="$TMP_DIR/response.log"
SERVER_LOG="$TMP_DIR/server.log"
HEALTH_LOG="$TMP_DIR/health.log"

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [[ "${KEEP_TEST_ARTIFACTS:-0}" != "1" ]]; then
    rm -rf "$TMP_DIR"
  else
    printf 'Test artifacts retained at %s\n' "$TMP_DIR"
  fi
}
trap cleanup EXIT

cat > "$SERVER_SCRIPT" <<'NODE'
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';

const portFile = process.argv[2];
const responseLog = process.argv[3];
const server = createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    appendFileSync(responseLog, JSON.stringify({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body,
      responseStatus: 204,
    }) + '\n');
    response.writeHead(204);
    response.end();
    setTimeout(() => server.close(), 50);
  });
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(portFile, String(server.address().port));
});
NODE

node "$SERVER_SCRIPT" "$PORT_FILE" "$RESPONSE_LOG" >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 50); do
  [[ -s "$PORT_FILE" ]] && break
  sleep 0.1
done
[[ -s "$PORT_FILE" ]] || {
  cat "$SERVER_LOG" >&2 || true
  printf 'Local webhook receiver did not start\n' >&2
  exit 1
}

PORT="$(cat "$PORT_FILE")"
[[ "$PORT" =~ ^[0-9]+$ ]] || { printf 'Invalid local receiver port\n' >&2; exit 1; }

set +e
BACKUP_ROOT="$TMP_DIR/missing-backups" \
HEALTH_STATE_DIR="$TMP_DIR/health-state" \
HEALTH_LOCK_FILE="$TMP_DIR/health.lock" \
ALERT_WEBHOOK_URL="http://127.0.0.1:$PORT/backup-alert" \
RADARMATRIX_BACKUP_CONFIG=/dev/null \
  "$HEALTH_SCRIPT" >"$HEALTH_LOG" 2>&1
HEALTH_EXIT=$?
set -e

if [[ "$HEALTH_EXIT" -ne 1 ]]; then
  printf 'Expected simulated health-check failure exit code 1, got %s\n' "$HEALTH_EXIT" >&2
  cat "$HEALTH_LOG" >&2
  exit 1
fi

for _ in $(seq 1 50); do
  [[ -s "$RESPONSE_LOG" ]] && break
  sleep 0.1
done

[[ -s "$RESPONSE_LOG" ]] || {
  printf 'No webhook request was captured\n' >&2
  cat "$HEALTH_LOG" >&2
  exit 1
}

python3 - "$RESPONSE_LOG" "$HEALTH_LOG" <<'PY'
import json
import pathlib
import sys

response = json.loads(pathlib.Path(sys.argv[1]).read_text().splitlines()[0])
health_log = pathlib.Path(sys.argv[2]).read_text()
assert response['method'] == 'POST', response
assert response['url'] == '/backup-alert', response
assert response['responseStatus'] == 204, response
payload = json.loads(response['body'])
assert payload['source'] == 'radarmatrix-cloud-desktop-backup-health', payload
assert 'backup root does not exist' in payload['text'], payload
assert 'ALERT:' in health_log, health_log
print('Local webhook delivery test: passed')
print(f"HTTP response: {response['responseStatus']}")
print(f"Alert payload: {response['body']}")
PY
