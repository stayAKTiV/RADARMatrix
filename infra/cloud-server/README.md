# RADARMatrix persistent cloud server

This bundle runs the RADARMatrix local-model foundation on a persistent Ubuntu server:

```text
Open WebUI ─┐
            ├── Ollama ─── model and embedding volumes
RADAR UI ───┘

RADARMatrix runtime ─── governed API, workspace state, memory, RAG sources
```

The Compose file keeps Ollama, Open WebUI, and the RADARMatrix runtime on an internal Docker network. Host ports are bound to loopback only. Expose them through an authenticated TLS reverse proxy or an SSH tunnel; do not publish Ollama directly to the internet.

## What is persistent

Named Docker volumes preserve:

- Ollama model files in `radarmatrix-ollama-models`.
- Open WebUI data in `radarmatrix-open-webui-data`.
- RADARMatrix workspace JSON, durable memory, and RAG sources in `radarmatrix-runtime-data`.

The server must have enough disk for the selected chat model, the embedding model, Open WebUI data, and RAG sources. Model size varies by tag and quantization. Check the available disk before pulling a model.

## Requirements

- Ubuntu server with Docker Engine and the Compose plugin.
- Node is not required on the host; it is included in the RADARMatrix runtime image.
- SSH access for first setup and operational maintenance.
- A TLS reverse proxy if Open WebUI or the RADARMatrix runtime will be reached remotely.
- A backup destination for the named volumes and RAG sources.

## First setup

From a checkout of this repository on the server:

```bash
cd RADARMatrix
cp infra/cloud-server/.env.example infra/cloud-server/.env
chmod 600 infra/cloud-server/.env
$EDITOR infra/cloud-server/.env
```

Set a unique `RADARMATRIX_CALLER_ID`. Do not use the example value. Then build and start the stack:

```bash
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml up -d --build
```

Check service state and health:

```bash
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml ps

curl -fsS http://127.0.0.1:4173/api/health
```

A healthy runtime reports the configured storage mode and `mutations_paused: true`. Production storage and authentication must be configured before enabling state-changing operations.

## Pull the models

Confirm the tags in the local Ollama catalog before pulling them:

```bash
set -a
. infra/cloud-server/.env
set +a

docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml exec ollama \
  ollama pull "$OLLAMA_MODEL"

docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml exec ollama \
  ollama pull "$OLLAMA_EMBEDDING_MODEL"
```

The default chat tag is `qwen2.5:3b`, selected as a modest CPU fallback for the initial 2 OCPU / 12 GB ARM64 Always Free host. It is not a high-throughput coding model. Larger models should be offloaded to a separately provisioned worker or hosted provider after cost and data-policy review. Model availability and quality remain unverified until the target server completes a real health check and test prompt.

## Access Open WebUI safely

Open WebUI is bound to `127.0.0.1:3000`. For an operator SSH tunnel:

```bash
ssh -N -L 3000:127.0.0.1:3000 USER@SERVER
```

Then open `http://127.0.0.1:3000` locally. Create the first administrator account, then keep `OPEN_WEBUI_ENABLE_SIGNUP=false`.

For public or team access, place Open WebUI behind a TLS reverse proxy with authentication and rate limits. Do not expose port `11434` publicly.

## RADARMatrix runtime boundary

The runtime container is the existing Brand Studio governed API surface. It preserves the repository's workspace, approval, and fail-closed behavior. The local Ollama adapter and RAG modules are included in the image and use the internal `ollama:11434` address.

This Compose file does not claim that the live MCP HTTP transport, OAuth issuer, external connectors, or Halo OS are activated. Those require separate configuration and authorization. The runtime should remain behind the reverse proxy until production authentication and storage are configured.

## Persistent storage and backups

Inspect volumes:

```bash
docker volume ls | grep radarmatrix
```

Back up the RADARMatrix data volume before upgrades or migrations. Example archive:

```bash
mkdir -p backups

docker run --rm \
  -v radarmatrix-runtime-data:/source:ro \
  -v "$PWD/backups":/backup \
  alpine:3.20 \
  tar czf /backup/radarmatrix-runtime-$(date -u +%Y%m%dT%H%M%SZ).tgz -C /source .
```

Back up Open WebUI data separately. Treat Ollama model volumes as reproducible cache only unless model customization data is stored there.

## Operations

```bash
# Follow logs
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml logs -f --tail=200

# Update images and rebuild the runtime
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml pull

docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml up -d --build

# Stop without deleting data
docker compose --env-file infra/cloud-server/.env \
  -f infra/cloud-server/docker-compose.yml down
```

Do not run `docker compose down -v` unless the named volumes and all local model, WebUI, workspace, memory, and RAG data may be deleted.

## Security checklist

- Restrict SSH to trusted keys and users.
- Enable a host firewall and expose only SSH plus the reverse-proxy ports.
- Keep `.env` mode `0600` and outside version control.
- Do not expose Ollama directly to the public internet.
- Use TLS and authentication for Open WebUI and RADARMatrix.
- Configure production storage before enabling mutations.
- Keep approval gates and the emergency-stop path enabled.
- Test restore procedures before treating the server as durable.
- Pin image versions after the first validated deployment instead of relying indefinitely on mutable `latest` or `main` tags.
