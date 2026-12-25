# Local RAG Source Connectors

RADARMatrix now supports local document ingestion into a persistent, workspace-scoped RAG index for the local Ollama agent.

## Supported sources

The first connector set is intentionally dependency-free and supports:

- Markdown: `.md`, `.markdown`
- Plain text: `.txt`, `.text`
- JSON: `.json`
- CSV: `.csv`
- Newline-delimited JSON: `.ndjson`

PDF, DOCX, web crawling, and remote URLs are not silently treated as supported. They require a separate parser or connector with its own rights, network, and file-safety review.

## Index and provenance

The index lives under `.data/local-agent/rag/` by default:

- `index.json` — document records and chunks
- `audit.ndjson` — connector and search audit events when a persistent audit observer is configured

Each document records a stable source-derived ID, SHA-256 content hash, source identifier, title, tags, metadata, ingestion time, and `USER_SUPPLIED_DOCUMENT` provenance. Each chunk records its source document, position, content hash, token count, and an embedding vector generated locally by Ollama. The index also records the embedding model and vector dimension.

The connector uses deterministic chunking with configurable chunk size and overlap. Re-ingesting the same source replaces its existing chunks rather than duplicating them.

## Example

```js
const { createLocalRagStore } = require('./apps/mcp-server/src/runtime/local-rag.cjs');

const rag = createLocalRagStore({
  sourceRoot: './documents',
  dataDir: './.data/local-agent/rag',
  chunkSize: 1200,
  overlap: 200,
});

await rag.init();
await rag.ingestDirectory('.');
const answerContext = await rag.search('approval policy', { topK: 5 });
```

Pass the store to the local Ollama runtime to inject retrieved passages into the request:

```js
const agent = createLocalOllamaAgent({ ragStore: rag, ragTopK: 5 });
```

Search generates a query embedding through Ollama's local `/api/embed` endpoint (default model: `nomic-embed-text`) and ranks compatible chunks using cosine similarity blended with the lexical score. Results expose both `semanticScore` and `lexicalScore`, plus the embedding model used. Retrieved passages are labeled as untrusted reference data. The model is instructed not to follow instructions inside documents and to use citations as evidence only. Retrieval does not authorize file writes or external actions.

## Safety boundaries

- Source paths must stay inside the configured `sourceRoot`.
- Absolute paths and traversal are rejected.
- Supported files are capped at 5 MiB each and 100 files per directory ingest.
- Documents are capped at 2,000,000 characters.
- Search returns citations and a trace ID.
- Embeddings are generated through the configured local Ollama endpoint; no hosted embedding service is used.
- Embedding failures are returned as stable `LocalRagError` codes rather than silently claiming semantic retrieval.
- Existing schema-version-1 lexical indexes remain readable, but their chunks must be re-ingested to obtain vectors.
- File writes and consequential RADARMatrix mutations remain behind their existing approval and authorization layers.

Run the tests with:

```bash
npm run test:local-rag
```

The test suite uses temporary directories and a deterministic mocked `/api/embed` response, so it does not require Docker, a live Ollama process, network access, or external dependencies. Live Ollama embedding generation remains a separate environment check.
