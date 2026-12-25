# Local Ollama Agent Foundation

This is the RADARMatrix implementation of the attached local-agent training pattern:

```text
local computer
├── Ollama                    local model runtime
├── Open WebUI                local chat interface
├── RADARMatrix runtime       governed orchestration and audit boundary
├── bounded local tools       workspace-scoped file access
└── local durable state       memory and audit files
```

The stack is local-first, but “local” does not mean unrestricted authority. Model output is untrusted data. The host runtime—not a prompt—decides whether a tool can run.

## 1. Start Ollama and Open WebUI

From the repository root:

```bash
docker compose -f infra/ollama/docker-compose.yml up -d
```

Open WebUI is available at `http://127.0.0.1:3000`. Ollama is bound to loopback at `http://127.0.0.1:11434`; it is not exposed on the LAN by this compose file.

## 2. Pull a local model

The source training PDF uses `dolphin-mixtral` as its recommended model. Model tags change over time, so confirm the tag exists in the local Ollama catalog before pulling it:

```bash
docker compose -f infra/ollama/docker-compose.yml exec ollama ollama pull dolphin-mixtral
docker compose -f infra/ollama/docker-compose.yml exec ollama ollama pull nomic-embed-text
```

If that tag is unavailable, choose a locally available model appropriate for the machine and set `OLLAMA_MODEL` when invoking the runtime. Do not treat model availability or model behavior as verified until a real local health check succeeds.

The RAG connector uses `nomic-embed-text` through Ollama's `/api/embed` endpoint by default. Override it with `OLLAMA_EMBEDDING_MODEL`; the endpoint follows `OLLAMA_BASE_URL` unless a store-specific embedding URL is supplied.

## 3. Run the RADARMatrix runtime

The governed adapter is implemented in `apps/mcp-server/src/runtime/local-ollama-agent.cjs`. It uses Ollama’s local `/api/chat` endpoint and defaults to:

- base URL: `http://127.0.0.1:11434`
- model: `dolphin-mixtral`
- workspace root: `.data/local-agent`

The adapter does not expose a shell or arbitrary code execution tool. Its file tools are:

- `readFromFile(filename)` — read-only, workspace-scoped
- `writeToFile(filename, content, approval)` — workspace-scoped and requires `{ approved: true }`

Absolute paths and `..` traversal are rejected. File and prompt sizes are bounded. Audit events contain request metadata but never prompt contents or credentials.

## 4. Open WebUI boundary

Open WebUI is a local operator interface to Ollama. It is not an authorization bypass for RADARMatrix. Any action that changes RADARMatrix state must still pass through the existing workspace authentication, RBAC, approval, and audit layers.

Do not put secrets in prompts, model files, compose files, screenshots, or logs. Keep `.env` files uncommitted and use the existing RADARMatrix approval ledger for consequential actions.

## 5. Stop and remove the local stack

```bash
docker compose -f infra/ollama/docker-compose.yml down
```

Omitting `-v` preserves the downloaded model and Open WebUI data. Use `down -v` only when intentionally deleting local state.

## Verification status

The source architecture is implemented and covered by unit tests with mocked Ollama responses. A live model pull, local GPU/CPU performance check, and Open WebUI browser check remain **UNVERIFIED** until Docker and Ollama are available on the target computer.
