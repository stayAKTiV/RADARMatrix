#!/usr/bin/env bash
set -Eeuo pipefail

# Deploy the verified Matrix Console build as a private-by-default static-assets
# Worker. The deployment creates no route, custom domain, bindings, vars or secrets.
# A custom hostname is attached separately only after Cloudflare Access is ready.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT_DIR/apps/matrix-console/dist"
WORKER_NAME="${CLOUDFLARE_WORKER_NAME:-radarmatrix-console-staging}"
ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-825459f1f313c6c9427bf6718bbd4907}"
COMPATIBILITY_DATE="${CLOUDFLARE_COMPATIBILITY_DATE:-$(date -u +%F)}"
WRANGLER_VERSION="${WRANGLER_VERSION:-4.157.0}"
EXPECTED_ACCOUNT_ID="825459f1f313c6c9427bf6718bbd4907"
EXPECTED_WORKER_NAME="radarmatrix-console-staging"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/radarmatrix-wrangler.XXXXXX")"
WORKER_ENTRY="$TMP_DIR/worker.js"
WRANGLER_CONFIG="$TMP_DIR/wrangler.toml"

cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

fail() { echo "ERROR: $*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail "node is required"
command -v npm >/dev/null 2>&1 || fail "npm is required"
[[ -n "${CLOUDFLARE_API_TOKEN:-}" ]] || fail "CLOUDFLARE_API_TOKEN is not set"
[[ "$ACCOUNT_ID" == "$EXPECTED_ACCOUNT_ID" ]] || fail "Refusing deployment to unexpected Cloudflare account"
[[ "$WORKER_NAME" == "$EXPECTED_WORKER_NAME" ]] || fail "Refusing unexpected Worker name"

cd "$ROOT_DIR"

echo "==> Building Matrix Console"
npm run typecheck
npm run build:matrix-console
npm run test:matrix-console
npm run create:cloudflare-manifest

[[ -f "$DIST_DIR/index.html" ]] || fail "missing $DIST_DIR/index.html"
[[ -f "$DIST_DIR/manus-routes.json" ]] || fail "missing $DIST_DIR/manus-routes.json"
find "$DIST_DIR" -type f -print -quit | grep -q . || fail "asset directory is empty"

cat > "$WORKER_ENTRY" <<'EOF'
export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
};
EOF

# workers.dev is explicitly disabled. No route or custom hostname is created here.
cat > "$WRANGLER_CONFIG" <<EOF
name = "$WORKER_NAME"
account_id = "$ACCOUNT_ID"
compatibility_date = "$COMPATIBILITY_DATE"
workers_dev = false

[assets]
directory = "$DIST_DIR"
binding = "ASSETS"
EOF

echo "==> Wrangler $(npx --yes "wrangler@$WRANGLER_VERSION" --version | head -1)"
echo "==> Deploying $WORKER_NAME to the verified Cloudflare account"

WRANGLER_ARGS=(
  deploy "$WORKER_ENTRY"
  --config "$WRANGLER_CONFIG"
  --compatibility-date "$COMPATIBILITY_DATE"
  --name "$WORKER_NAME"
  --strict
  --no-bundle
  --message "RADARMatrix protected console staging $(git rev-parse --short HEAD 2>/dev/null || echo local)"
)

if [[ "${WRANGLER_DRY_RUN:-0}" == "1" ]]; then
  WRANGLER_ARGS+=(--dry-run)
  echo "==> Dry run enabled; no Cloudflare upload will occur"
fi

npx --yes "wrangler@$WRANGLER_VERSION" "${WRANGLER_ARGS[@]}"

echo "==> Deployment complete"
echo "Worker: $WORKER_NAME"
echo "Account: $ACCOUNT_ID"
echo "workers.dev: disabled"
echo "Custom domain and route: not created by this script"
echo "Build: $DIST_DIR"
