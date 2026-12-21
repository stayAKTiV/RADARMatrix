#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${1:-$ROOT/infra/cloud-desktop/.env.gui}"
COMPOSE_FILE="$ROOT/infra/cloud-desktop/docker-compose.gui.yml"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing GUI environment file: $ENV_FILE" >&2
  echo "Copy infra/cloud-desktop/.env.gui.example to .env.gui and set local values." >&2
  exit 2
fi

command -v docker >/dev/null 2>&1 || { echo "Docker CLI is required." >&2; exit 2; }
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin is required." >&2; exit 2; }

rendered="$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" config)"
grep -q '127.0.0.1:' <<<"$rendered" || { echo "GUI port must bind to loopback only." >&2; exit 1; }
grep -q 'radarmatrix-cloud-desktop-gui-home' <<<"$rendered" || { echo "Persistent GUI home volume missing." >&2; exit 1; }
grep -q 'radarmatrix-cloud-desktop-workspace' <<<"$rendered" || { echo "Shared workspace volume missing." >&2; exit 1; }
grep -q 'radarmatrix-internal' <<<"$rendered" || { echo "Internal network missing." >&2; exit 1; }

if grep -Eiq 'privileged:[[:space:]]*true|/var/run/docker.sock|/:[[:space:]]*/host' <<<"$rendered"; then
  echo "Unsafe host privilege or mount detected." >&2
  exit 1
fi

echo "GUI stack preflight passed. This validates Compose configuration only; it does not prove that a cloud host or desktop session is running."
