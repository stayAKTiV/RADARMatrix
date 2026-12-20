'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { readFile, writeFile, readdir, stat, mkdir, rename } = require('node:fs/promises');
const { resolve, relative, isAbsolute, extname, join } = require('node:path');

const SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const DEFAULT_CHUNK_SIZE = 1200;
const DEFAULT_CHUNK_OVERLAP = 200;
const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text';
const DEFAULT_EMBEDDING_TIMEOUT_MS = 30_000;
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
const MAX_DOCUMENT_CHARS = 2_000_000;
const MAX_FILES_PER_INGEST = 100;
const SUPPORTED_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.text', '.json', '.csv', '.ndjson']);

class LocalRagError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'LocalRagError';
    this.code = code;
    this.status = status;
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function tokenize(value) {
  return String(value).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
}

function normalizeText(value) {
  return String(value).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function chunkText(text, { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP } = {}) {
  if (!Number.isInteger(chunkSize) || chunkSize < 100) throw new LocalRagError('INVALID_CHUNK_SIZE', 'chunkSize must be an integer of at least 100');
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) throw new LocalRagError('INVALID_CHUNK_OVERLAP', 'overlap must be between 0 and chunkSize');
  const normalized = normalizeText(text);
  if (!normalized) return [];
  const chunks = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + chunkSize);
    if (end < normalized.length) {
      const boundary = Math.max(normalized.lastIndexOf('\n\n', end), normalized.lastIndexOf(' ', end));
      if (boundary > start + Math.floor(chunkSize * 0.55)) end = boundary;
    }
    const content = normalized.slice(start, end).trim();
    if (content) chunks.push({ content, start, end });
    if (end >= normalized.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function parseDocument(text, extension) {
  const normalized = normalizeText(text);
  if (extension === '.json') {
    try { return JSON.stringify(JSON.parse(normalized), null, 2); } catch { throw new LocalRagError('INVALID_DOCUMENT', 'JSON source is not valid JSON'); }
  }
  if (extension === '.ndjson') {
    const rows = normalized.split('\n').filter(Boolean).map((line, index) => {
      try { return JSON.parse(line); } catch { throw new LocalRagError('INVALID_DOCUMENT', `NDJSON source has invalid JSON on line ${index + 1}`); }
    });
    return JSON.stringify(rows, null, 2);
  }
  return normalized;
}

function createLocalRagStore({
  dataDir = join(process.cwd(), '.data', 'local-agent', 'rag'),
  sourceRoot = process.env.RADARMATRIX_RAG_SOURCE_ROOT || process.cwd(),
  audit = () => {},
  now = () => new Date().toISOString(),
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_CHUNK_OVERLAP,
  embeddingBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
  embeddingModel = process.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
  embeddingFetch = globalThis.fetch,
  embeddingTimeoutMs = DEFAULT_EMBEDDING_TIMEOUT_MS,
  semanticWeight = 0.8,
} = {}) {
  const root = resolve(sourceRoot);
  const dir = resolve(dataDir);
  const indexFile = join(dir, 'index.json');
  const auditFile = join(dir, 'audit.ndjson');
  let documents = new Map();
  let chunks = new Map();
  let embeddingDimension = null;
  const embeddingEndpoint = `${String(embeddingBaseUrl).replace(/\/$/, '')}/api/embed`;

  if (!Number.isFinite(semanticWeight) || semanticWeight < 0 || semanticWeight > 1) throw new LocalRagError('INVALID_SEMANTIC_WEIGHT', 'semanticWeight must be between 0 and 1');

  function safeSourcePath(input, { allowRoot = false } = {}) {
    if (typeof input !== 'string' || input.trim() === '') throw new LocalRagError('INVALID_PATH', 'A source path is required');
    if (isAbsolute(input)) throw new LocalRagError('PATH_OUTSIDE_SOURCE_ROOT', 'Absolute source paths are not allowed', 403);
    const target = resolve(root, input);
    const rel = relative(root, target);
    if ((!rel && !allowRoot) || rel.startsWith('..') || isAbsolute(rel)) throw new LocalRagError('PATH_OUTSIDE_SOURCE_ROOT', 'Source path must remain inside the configured source root', 403);
    return target;
  }

  function auditEvent(event) {
    const record = { traceId: event.traceId || `trace_${randomUUID()}`, timestamp: now(), ...event };
    try { audit(record); } catch { /* audit observers must not break ingestion */ }
    return record;
  }

  async function persist() {
    await mkdir(dir, { recursive: true });
    const snapshot = { schemaVersion: SCHEMA_VERSION, embeddingModel, embeddingDimension, documents: [...documents.values()], chunks: [...chunks.values()] };
    const temp = `${indexFile}.tmp`;
    await writeFile(temp, JSON.stringify(snapshot, null, 2), 'utf8');
    await rename(temp, indexFile);
  }

  async function init() {
    try {
      const raw = await readFile(indexFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || ![LEGACY_SCHEMA_VERSION, SCHEMA_VERSION].includes(parsed.schemaVersion) || !Array.isArray(parsed.documents) || !Array.isArray(parsed.chunks)) throw new LocalRagError('CORRUPT_INDEX', 'RAG index schema is invalid', 500);
      documents = new Map(parsed.documents.map((record) => [record.id, record]));
      chunks = new Map(parsed.chunks.map((record) => [record.id, { ...record, embedding: Array.isArray(record.embedding) ? record.embedding : null }]));
      embeddingDimension = parsed.embeddingDimension || [...chunks.values()].find((chunk) => Array.isArray(chunk.embedding))?.embedding.length || null;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (error instanceof LocalRagError) throw error;
        throw new LocalRagError('CORRUPT_INDEX', 'RAG index is not valid JSON', 500);
      }
      await persist();
    }
    await mkdir(dir, { recursive: true });
    try { await readFile(auditFile, 'utf8'); } catch (error) { if (error.code === 'ENOENT') await writeFile(auditFile, '', 'utf8'); else throw error; }
    return { dataDir: dir, sourceRoot: root, documents: documents.size, chunks: chunks.size, embeddedChunks: [...chunks.values()].filter((chunk) => Array.isArray(chunk.embedding)).length, embeddingModel };
  }

  async function embedTexts(texts) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    if (typeof embeddingFetch !== 'function') throw new LocalRagError('EMBEDDING_UNAVAILABLE', 'No fetch implementation is available for local embeddings', 503);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), embeddingTimeoutMs);
    let response;
    try {
      response = await embeddingFetch(embeddingEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: embeddingModel, input: texts }),
        signal: controller.signal,
      });
    } catch {
      throw new LocalRagError('EMBEDDING_UNAVAILABLE', 'The local Ollama embedding endpoint could not be reached', 503);
    } finally {
      clearTimeout(timer);
    }
    if (!response || !response.ok) throw new LocalRagError('EMBEDDING_HTTP_ERROR', `Ollama embeddings returned HTTP ${response?.status || 503}`, 503);
    let body;
    try { body = await response.json(); } catch { throw new LocalRagError('EMBEDDING_INVALID_RESPONSE', 'Ollama embeddings returned invalid JSON', 502); }
    const vectors = validateEmbeddingVectors(body?.embeddings, texts.length, embeddingDimension);
    const dimension = vectors[0].length;
    embeddingDimension = dimension;
    return vectors;
  }

  function validateEmbeddingVectors(vectors, expectedCount, expectedDimension = null) {
    if (!Array.isArray(vectors)) throw new LocalRagError('EMBEDDING_INVALID_RESPONSE', 'Ollama embeddings response must contain an embeddings array', 502);
    if (vectors.length !== expectedCount) throw new LocalRagError('EMBEDDING_COUNT_MISMATCH', `Ollama returned ${vectors.length} embeddings for ${expectedCount} inputs`, 502);
    if (vectors.some((vector) => !Array.isArray(vector) || vector.length === 0)) throw new LocalRagError('EMBEDDING_INVALID_VECTOR', 'Ollama returned an empty or non-array embedding vector', 502);
    if (vectors.some((vector) => vector.some((value) => !Number.isFinite(value)))) throw new LocalRagError('EMBEDDING_INVALID_VECTOR', 'Ollama returned an embedding vector containing a non-finite value', 502);
    const dimension = vectors[0].length;
    if (vectors.some((vector) => vector.length !== dimension) || (expectedDimension !== null && dimension !== expectedDimension)) throw new LocalRagError('EMBEDDING_DIMENSION_MISMATCH', 'Ollama embeddings returned an inconsistent vector dimension', 502);
    return vectors;
  }

  function cosineSimilarity(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return null;
    let dot = 0; let leftNorm = 0; let rightNorm = 0;
    for (let index = 0; index < left.length; index += 1) {
      dot += left[index] * right[index];
      leftNorm += left[index] ** 2;
      rightNorm += right[index] ** 2;
    }
    if (leftNorm === 0 || rightNorm === 0) return 0;
    return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
  }

  async function ingestText({ source, text, title = null, tags = [], metadata = {}, replace = true } = {}) {
    if (typeof source !== 'string' || source.trim() === '') throw new LocalRagError('SOURCE_REQUIRED', 'A source identifier is required');
    if (typeof text !== 'string' || text.trim() === '') throw new LocalRagError('EMPTY_DOCUMENT', 'Document text must be non-empty');
    if (text.length > MAX_DOCUMENT_CHARS) throw new LocalRagError('DOCUMENT_TOO_LARGE', `Documents are limited to ${MAX_DOCUMENT_CHARS} characters`, 413);
    const normalized = parseDocument(text, extname(source).toLowerCase());
    const documentHash = sha256(normalized);
    const documentId = `doc_${sha256(source).slice(0, 16)}`;
    if (replace) {
      for (const [id, chunk] of chunks) if (chunk.documentId === documentId) chunks.delete(id);
    }
    const record = { id: documentId, source, title: title || source.split('/').pop(), tags: Array.isArray(tags) ? tags.map(String) : [], metadata: { ...metadata }, contentHash: documentHash, provenance: 'USER_SUPPLIED_DOCUMENT', ingestedAt: now() };
    documents.set(documentId, record);
    const pieces = chunkText(normalized, { chunkSize, overlap });
    const embeddings = await embedTexts(pieces.map((piece) => piece.content));
    pieces.forEach((piece, index) => {
      const id = `chunk_${sha256(`${documentId}:${piece.content}`).slice(0, 20)}`;
      chunks.set(id, { id, documentId, source, chunkIndex: index, start: piece.start, end: piece.end, content: piece.content, contentHash: sha256(piece.content), tokenCount: tokenize(piece.content).length, embedding: embeddings[index], embeddingModel });
    });
    await persist();
    auditEvent({ type: 'rag.ingest', documentId, source, chunks: pieces.length, contentHash: documentHash });
    return { document: { ...record }, chunks: pieces.length, replaced: replace };
  }

  async function ingestFile(path, options = {}) {
    const target = safeSourcePath(path);
    const extension = extname(target).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) throw new LocalRagError('UNSUPPORTED_SOURCE_TYPE', `Unsupported source extension: ${extension || '(none)'}`);
    const info = await stat(target).catch(() => { throw new LocalRagError('SOURCE_NOT_FOUND', 'Source file does not exist', 404); });
    if (!info.isFile()) throw new LocalRagError('SOURCE_NOT_FILE', 'Source path is not a regular file');
    if (info.size > MAX_SOURCE_BYTES) throw new LocalRagError('SOURCE_TOO_LARGE', `Source files are limited to ${MAX_SOURCE_BYTES} bytes`, 413);
    const text = await readFile(target, 'utf8');
    return ingestText({ ...options, source: relative(root, target).replaceAll('\\', '/'), text, metadata: { ...options.metadata, connector: 'local-file', extension } });
  }

  async function ingestDirectory(path = '.', options = {}) {
    const target = safeSourcePath(path, { allowRoot: true });
    const entries = await readdir(target, { withFileTypes: true }).catch(() => { throw new LocalRagError('SOURCE_NOT_FOUND', 'Source directory does not exist', 404); });
    const results = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (results.length >= MAX_FILES_PER_INGEST) throw new LocalRagError('TOO_MANY_SOURCES', `A directory ingest is limited to ${MAX_FILES_PER_INGEST} files`, 413);
      const child = join(path, entry.name);
      if (entry.isFile() && SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase())) results.push(await ingestFile(child, options));
    }
    return { path, files: results, count: results.length };
  }

  async function search(query, { topK = 5, documentId = null, tags = [] } = {}) {
    if (typeof query !== 'string' || query.trim() === '') throw new LocalRagError('EMPTY_QUERY', 'A search query is required');
    if (!Number.isInteger(topK) || topK < 1 || topK > 50) throw new LocalRagError('INVALID_TOP_K', 'topK must be between 1 and 50');
    const terms = tokenize(query);
    const [queryEmbedding] = await embedTexts([query]);
    const requiredTags = Array.isArray(tags) ? tags.map((tag) => String(tag).toLowerCase()) : [];
    const candidates = [];
    for (const chunk of chunks.values()) {
      const document = documents.get(chunk.documentId);
      if (!document || (documentId && document.id !== documentId)) continue;
      if (requiredTags.length && !requiredTags.every((tag) => document.tags.map((value) => value.toLowerCase()).includes(tag))) continue;
      const haystack = chunk.content.toLowerCase();
      const counts = new Map(tokenize(chunk.content).map((term) => [term, 0]));
      for (const term of tokenize(chunk.content)) counts.set(term, (counts.get(term) || 0) + 1);
      const matched = terms.filter((term) => counts.has(term));
      const phraseBoost = haystack.includes(query.toLowerCase()) ? 2 : 0;
      const lexicalScore = terms.length ? (matched.reduce((sum, term) => sum + 1 + Math.log1p(counts.get(term)), 0) / Math.sqrt(chunk.tokenCount || 1)) + phraseBoost : 0;
      const semanticScore = cosineSimilarity(queryEmbedding, chunk.embedding);
      const score = semanticScore === null ? lexicalScore : (semanticScore * semanticWeight) + (lexicalScore * (1 - semanticWeight));
      if (score > 0) candidates.push({ score, lexicalScore, semanticScore, chunk, document });
    }
    candidates.sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id));
    const results = candidates.slice(0, topK).map(({ score, lexicalScore, semanticScore, chunk, document }) => ({ score: Number(score.toFixed(6)), lexicalScore: Number(lexicalScore.toFixed(6)), semanticScore: semanticScore === null ? null : Number(semanticScore.toFixed(6)), citation: { documentId: document.id, source: document.source, title: document.title, chunkIndex: chunk.chunkIndex, contentHash: chunk.contentHash }, content: chunk.content, metadata: document.metadata, provenance: document.provenance, embeddingModel: chunk.embeddingModel || null }));
    const trace = { traceId: `trace_${randomUUID()}`, query, returned: results.length, at: now() };
    auditEvent({ type: 'rag.search', traceId: trace.traceId, queryHash: sha256(query), returned: results.length, mode: 'semantic_vector' });
    return { results, trace };
  }

  function stats() { return { documents: documents.size, chunks: chunks.size, embeddedChunks: [...chunks.values()].filter((chunk) => Array.isArray(chunk.embedding)).length, embeddingModel, embeddingDimension, embeddingBaseUrl: String(embeddingBaseUrl).replace(/\/$/, ''), sourceRoot: root, dataDir: dir }; }
  return { init, ingestText, ingestFile, ingestDirectory, search, stats, embedTexts, chunkText, supportedExtensions: [...SUPPORTED_EXTENSIONS] };
}

module.exports = { LocalRagError, createLocalRagStore, chunkText, SUPPORTED_EXTENSIONS, SCHEMA_VERSION, DEFAULT_EMBEDDING_MODEL };
