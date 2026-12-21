#!/usr/bin/env bash
set -Eeuo pipefail

# Host-side operator utility. It does not expose Docker or a package manager to
# the Matrix API. All container access remains an explicit operator action.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.yml"
APPROVAL_FILE="${ROOT_DIR}/approved-extensions.json"
SERVICE="extension-host"
VOLUME="radarmatrix-extension-host-vsix"
DOCKER_BIN="${DOCKER_BIN:-docker}"

usage() {
  cat <<'USAGE'
Usage:
  manage-extension-host.sh status
  manage-extension-host.sh list
  manage-extension-host.sh stage /path/to/approved-extension.vsix
  manage-extension-host.sh install <publisher.extension> <version> <filename.vsix>
  manage-extension-host.sh uninstall <publisher.extension> --confirm

The approval manifest is infra/extension-host/approved-extensions.json.
Each install requires an exact extension ID, version and SHA-256 digest in
that manifest. Packages are staged offline; the container has no marketplace
or general internet egress.
USAGE
}

compose() {
  "$DOCKER_BIN" compose -f "$COMPOSE_FILE" "$@"
}

case "${1:-}" in
  status)
    compose ps "$SERVICE"
    ;;
  list)
    compose exec -T "$SERVICE" code-server \
      --extensions-dir /home/coder/.local/share/code-server/extensions \
      --list-extensions --show-versions
    ;;
  stage)
    [[ $# -eq 2 && -f "$2" ]] || { usage >&2; exit 2; }
    source_path="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
    filename="$(basename "$source_path")"
    [[ "$filename" =~ ^[A-Za-z0-9._-]+\.vsix$ ]] || {
      echo "Refusing unsafe VSIX filename" >&2; exit 2;
    }
    "$DOCKER_BIN" volume inspect "$VOLUME" >/dev/null
    "$DOCKER_BIN" run --rm \
      -v "$VOLUME:/inbox" \
      -v "$source_path:/source.vsix:ro" \
      alpine:3.20 sh -eu -c 'cp /source.vsix "/inbox/'"$filename"'" && chmod 0444 "/inbox/'"$filename"'"'
    echo "Staged $filename. It is not installed or trusted until its manifest entry is approved."
    ;;
  install)
    [[ $# -eq 4 ]] || { usage >&2; exit 2; }
    extension_id="$2"
    version="$3"
    filename="$4"
    [[ "$extension_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || {
      echo "Invalid extension identifier" >&2; exit 2;
    }
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.-]+)?$ ]] || {
      echo "Invalid semantic version" >&2; exit 2;
    }
    [[ "$filename" =~ ^[A-Za-z0-9._-]+\.vsix$ ]] || {
      echo "Invalid VSIX filename" >&2; exit 2;
    }
    compose exec -T \
      -e EXTENSION_ID="$extension_id" \
      -e EXTENSION_VERSION="$version" \
      -e VSIX_FILENAME="$filename" \
      -e APPROVAL_FILE=/etc/radarmatrix/approved-extensions.json \
      "$SERVICE" bash -Eeuo pipefail -c '
        id="$EXTENSION_ID"; version="$EXTENSION_VERSION"; file="/var/lib/radarmatrix/vsix/$VSIX_FILENAME"
        [[ -f "$file" ]] || { echo "VSIX package is not staged" >&2; exit 3; }
        jq -e --arg id "$id" --arg version "$version" \
          ".extensions[] | select(.id == \\$id and .version == \\$version)" \
          "$APPROVAL_FILE" >/tmp/approved-extension.json
        expected="$(jq -r ".sha256" /tmp/approved-extension.json)"
        [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || { echo "Manifest digest is invalid" >&2; exit 4; }
        actual="$(sha256sum "$file" | cut -d " " -f 1)"
        [[ "$actual" == "$expected" ]] || { echo "VSIX SHA-256 does not match approved manifest" >&2; exit 5; }
        code-server --extensions-dir /home/coder/.local/share/code-server/extensions --install-extension "$file" --force
      '
    ;;
  uninstall)
    [[ $# -eq 3 && "$3" == "--confirm" ]] || { usage >&2; exit 2; }
    extension_id="$2"
    [[ "$extension_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || {
      echo "Invalid extension identifier" >&2; exit 2;
    }
    read -r -p "Uninstall $extension_id from the isolated RADARMatrix host? [y/N] " answer
    [[ "$answer" == "y" || "$answer" == "Y" ]] || exit 1
    compose exec -T "$SERVICE" code-server \
      --extensions-dir /home/coder/.local/share/code-server/extensions \
      --uninstall-extension "$extension_id"
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
