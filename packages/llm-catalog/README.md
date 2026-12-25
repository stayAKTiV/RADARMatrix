# LLM Provider Catalog

LLM provider catalog wired into RADARMatrix. Combines free-tier providers
sourced from upstream repositories with a broader Phase 2/3 expansion covering
direct provider APIs, inference platforms, specialist APIs and local inference.

## Sources

| Source | What it provides | License |
| --- | --- | --- |
| [mnfst/awesome-free-llm-apis](https://github.com/mnfst/awesome-free-llm-apis) | `data.json` — free-tier provider metadata, base URLs, rate limits, footnotes | No LICENSE file upstream; factual provider metadata vendored with attribution |
| [tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi) | `server/src/providers/index.ts` — `keyless: true` flags and OpenAI-compatible base URLs | MIT © 2026 Tashfeen Ahmed |
| RADARMatrix Phase 2/3 expansion | Direct provider APIs (OpenAI, Anthropic, Mistral, xAI, DeepSeek), inference platforms (Together, Fireworks, Cerebras, DeepInfra, Novita, Hugging Face, Replicate), specialist APIs (ElevenLabs, Deepgram, Stability AI, fal.ai, Voyage AI, Jina AI) and local inference (Ollama, LocalAI) | Original metadata compiled from public documentation |

Upstream `data.json` was last updated **2026-11-15**; this catalog was last
expanded **2026-12-18** (36 providers).

## Files

- `catalog.json` — the normalised catalog (providers, models, credential env
  vars, keyless flags, glossary, footnotes).
- `../../apps/mcp-server/src/runtime/llm-providers.cjs` — the runtime client.
- `../../tests/llm-providers.test.mjs` — the test suite.

## Credential model

**No API key is stored in this repository.** The runtime reads credentials from
the process environment at call time. A provider that needs a key and does not
find one fails closed with `CREDENTIAL_REQUIRED` naming the exact variable.

### Upstream-sourced providers

| Provider | Env var | Notes |
| --- | --- | --- |
| Aion Labs | `AION_API_KEY` | Card verification required (never charged) |
| Cohere | `COHERE_API_KEY` | Non-commercial use only |
| Google Gemini | `GEMINI_API_KEY` | Free-tier prompts may train Google products |
| Z AI (Zhipu) | `ZAI_API_KEY` | No card |
| AxForge | `AXFORGE_API_KEY` | 3M tokens / 30 days |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | 10K Neurons/day |
| Gonka Broker | `GONKA_API_KEY` | Phone verification |
| Groq | `GROQ_API_KEY` | No card |
| Kilo Code | `KILO_API_KEY` | **Keyless free pool also works** |
| LLM7.io | `LLM7_API_KEY` | **`turbo` models answer with no key** |
| ModelScope | `MODELSCOPE_API_KEY` | Alibaba Cloud + real-name verification |
| NVIDIA NIM | `NVIDIA_API_KEY` | Developer Program membership |
| OpenRouter | `OPENROUTER_API_KEY` | 17 `:free` models |
| OVHcloud AI Endpoints | `OVH_API_KEY` | **Anonymous tier needs no key** |
| Runcrate | `RUNCRATE_API_KEY` | GitHub sign-in for no-card usage |
| SiliconFlow | `SILICONFLOW_API_KEY` | Real-name verification |

### Phase 2/3 expanded providers

| Provider | Category | Env var | Notes |
| --- | --- | --- | --- |
| OpenAI | provider_api | `OPENAI_API_KEY` | GPT-4o, o-series reasoning |
| Anthropic | provider_api | `ANTHROPIC_API_KEY` | Claude Sonnet/Haiku/Opus; native Messages API |
| Mistral AI | provider_api | `MISTRAL_API_KEY` | EU-hosted; Codestral for code; OpenAI-compatible |
| xAI | provider_api | `XAI_API_KEY` | Grok models |
| DeepSeek | provider_api | `DEEPSEEK_API_KEY` | Low-cost; R1 reasoning |
| Together AI | inference_provider | `TOGETHER_API_KEY` | Broad open-model catalogue |
| Fireworks AI | inference_provider | `FIREWORKS_API_KEY` | Fast serverless inference |
| Cerebras | inference_provider | `CEREBRAS_API_KEY` | Wafer-scale; free tier |
| DeepInfra | inference_provider | `DEEPINFRA_API_KEY` | Low-cost; EU-hosted |
| Novita AI | inference_provider | `NOVITA_API_KEY` | Open + specialist models |
| Hugging Face Inference | inference_provider | `HF_TOKEN` | Thousands of open models |
| Replicate | inference_provider | `REPLICATE_API_TOKEN` | Community models; image/video/audio |
| ElevenLabs | speech_audio | `ELEVENLABS_API_KEY` | TTS and STT; free tier |
| Deepgram | speech_audio | `DEEPGRAM_API_KEY` | Speech-to-text |
| Stability AI | image_generation | `STABILITY_API_KEY` | Stable Image models |
| fal.ai | image_generation | `FAL_KEY` | FLUX image + video; EU-hosted |
| Voyage AI | embeddings | `VOYAGE_API_KEY` | Embeddings and reranking for RAG |
| Jina AI | embeddings | `JINA_API_KEY` | Embeddings, reranking, reader |
| Ollama | local_inference | *(keyless)* | Local inference at `localhost:11434` |
| LocalAI | local_inference | *(keyless)* | Local OpenAI-compatible at `localhost:8080` |

## Keyless providers (usable immediately, no owner credential)

| Provider | Base URL | Limit |
| --- | --- | --- |
| Kilo Code | `https://api.kilo.ai/api/gateway/v1` | 200 req/hr per IP |
| OVHcloud AI Endpoints | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | 2 req/min per IP per model |
| LLM7.io | `https://api.llm7.io/v1` | Undocumented; may end without notice |
| Ollama (local) | `http://localhost:11434` | Local hardware |
| LocalAI (local) | `http://localhost:8080` | Local hardware |

## Usage

```js
const { listProviders, chat, isConfigured } = require('./apps/mcp-server/src/runtime/llm-providers.cjs');

listProviders();                 // 36 providers with keyless/credential metadata
isConfigured('groq');            // false unless GROQ_API_KEY is set

// Keyless — works with no credential
await chat({
  providerId: 'ovhcloud-ai-endpoints',
  model: 'Meta-Llama-3_3-70B-Instruct',
  messages: [{ role: 'user', content: 'Hello' }],
});

// Local inference (Ollama must be running)
await chat({
  providerId: 'ollama',
  model: 'llama3.3',
  messages: [{ role: 'user', content: 'Hello' }],
});
```

## Regenerating

The upstream-sourced portion of `catalog.json` is generated from
`https://raw.githubusercontent.com/mnfst/awesome-free-llm-apis/main/data.json`.
The Phase 2/3 expansion entries are maintained directly in `catalog.json`.
After any change, run `npm test`.
