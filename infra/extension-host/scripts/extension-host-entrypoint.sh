#!/usr/bin/env bash
set -Eeuo pipefail

: "${PASSWORD:?Set EXTENSION_HOST_PASSWORD in the deployment environment}"

exec code-server \
  --bind-addr 0.0.0.0:8080 \
  --auth password \
  --disable-telemetry \
  --disable-update-check \
  --extensions-dir /home/coder/.local/share/code-server/extensions \
  /workspace
