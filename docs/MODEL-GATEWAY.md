# Secure model gateway

The model-provider bridge enforces a fail-closed staging policy before any model request is made. The low-level LLM client remains a primitive; runtime invocation and connection checks must go through `model-provider.invoke()` and `model-provider.checkConnection()`.

## Staging enablement

```bash
export RADARMATRIX_MODEL_GATEWAY_ENABLED=true
export RADARMATRIX_MODEL_GATEWAY_MODE=staging
export RADARMATRIX_MODEL_PROVIDER_ALLOWLIST=ollama,localai
```

The default allowlist is `ollama,localai`. An empty or explicitly restricted allowlist never restores those defaults. Local providers must use HTTP on a loopback hostname. Production runtime mode is always rejected, even if the staging flags are set.

## External providers

External providers require two separate approvals:

```bash
export RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL=true
export RADARMATRIX_MODEL_PROVIDER_ALLOWLIST=groq
```

Set the provider credential in the environment using the catalog's credential variable name; do not commit its value.

External providers must use HTTPS on a non-loopback host and must be in the supported OpenAI-compatible provider set. URL credentials and unresolved catalog placeholders are rejected.

## Request policy

- Caller `only` restrictions are intersected with the gateway allowlist.
- A disallowed preferred or requested provider is rejected instead of silently falling back to another provider.
- A requested model must exactly match a text or multimodal chat model offered by an allowed provider; image, embedding, speech, video, and reranking models are excluded.
- Timeouts abort the underlying fetch as well as stopping the wait.
- Receipt and audit metadata is scrubbed of resolved credentials; prompts, output, and credential values are not written to gateway audit events.

See `tests/secure-model-gateway.test.mjs` for the policy regression cases.
