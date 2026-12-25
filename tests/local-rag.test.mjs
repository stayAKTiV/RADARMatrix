import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { LocalRagError, createLocalRagStore, chunkText } = require('../apps/mcp-server/src/runtime/local-rag.cjs');
const { createLocalOllamaAgent } = require('../apps/mcp-server/src/runtime/local-ollama-agent.cjs');

let passed = 0;
let failed = 0;
function check(name, condition) { if (condition) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } }
async function throwsCode(fn, code) { try { await fn(); return false; } catch (error) { return error instanceof LocalRagError && error.code === code; } }

function mockEmbeddingFetch(_url, options) {
  const payload = JSON.parse(options.body);
  const inputs = Array.isArray(payload.input) ? payload.input : [payload.input];
  const vectorFor = (value) => {
    const text = String(value).toLowerCase();
    return [
      /evidence|proof|signal/.test(text) ? 1 : 0,
      /approval|authorize|authorization|policy/.test(text) ? 1 : 0,
      /community|people/.test(text) ? 1 : 0,
      /music|artist/.test(text) ? 1 : 0,
      /provenance|source/.test(text) ? 1 : 0,
    ];
  };
  return Promise.resolve({ ok: true, status: 200, async json() { return { model: payload.model, embeddings: inputs.map(vectorFor) }; } });
}

function weightSweepEmbeddingFetch(_url, options) {
  const payload = JSON.parse(options.body);
  const inputs = Array.isArray(payload.input) ? payload.input : [payload.input];
  const vectorFor = (value) => /semantic|query/.test(String(value).toLowerCase()) ? [1, 1] : [1, 0];
  return Promise.resolve({ ok: true, status: 200, async json() { return { model: payload.model, embeddings: inputs.map(vectorFor) }; } });
}

function fixedEmbeddingResponse(response) {
  return async () => ({ ok: true, status: 200, async json() { return response; } });
}

export async function runAllTests() {
  const root = await mkdtemp(join(tmpdir(), 'radarmatrix-rag-'));
  const sourceRoot = join(root, 'sources');
  const dataDir = join(root, 'index');
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, 'brand.md'), '# RADARMatrix\n\nRADARMatrix preserves evidence, provenance, and approval gates for remRADAR operations.');
  await writeFile(join(sourceRoot, 'facts.json'), JSON.stringify({ topic: 'African music', signal: 'community evidence' }));
  await writeFile(join(sourceRoot, 'ignored.bin'), 'not supported');

  const audit = [];
  const store = createLocalRagStore({ sourceRoot, dataDir, chunkSize: 180, overlap: 30, embeddingFetch: mockEmbeddingFetch, audit: (event) => audit.push(event) });
  const initialized = await store.init();
  check('R1: initializes a local persistent RAG index', initialized.documents === 0 && initialized.chunks === 0);
  check('R2: chunking preserves content with overlap', chunkText('alpha '.repeat(100), { chunkSize: 100, overlap: 20 }).length > 1);

  const markdown = await store.ingestFile('brand.md', { tags: ['brand', 'policy'] });
  check('R3: ingests a supported Markdown source', markdown.chunks >= 1 && markdown.document.provenance === 'USER_SUPPLIED_DOCUMENT');
  const json = await store.ingestFile('facts.json', { tags: ['research'] });
  check('R4: ingests and normalizes JSON sources', json.chunks >= 1);
  check('R5: rejects unsupported source extensions', await throwsCode(() => store.ingestFile('ignored.bin'), 'UNSUPPORTED_SOURCE_TYPE'));
  check('R6: rejects paths outside the configured source root', await throwsCode(() => store.ingestFile('../outside.md'), 'PATH_OUTSIDE_SOURCE_ROOT'));

  const search = await store.search('evidence approval', { topK: 3 });
  check('R7: retrieves matching chunks with ranked results', search.results.length >= 1 && search.results[0].score > 0);
  check('R8: retrieval returns source citations and hashes', typeof search.results[0].citation.source === 'string' && search.results[0].citation.contentHash.length === 64);
  const semanticSearch = await store.search('proof', { topK: 3 });
  check('R9: semantic retrieval matches a synonym without lexical overlap', semanticSearch.results.some((result) => result.semanticScore > 0 && result.lexicalScore === 0));
  const calibrationStore = createLocalRagStore({ sourceRoot, dataDir: join(root, 'calibration-index'), chunkSize: 1000, overlap: 100, embeddingFetch: mockEmbeddingFetch });
  await calibrationStore.init();
  await calibrationStore.ingestText({ source: 'lexical-heavy.txt', text: 'evidence '.repeat(80) });
  const calibrationResult = (await calibrationStore.search('evidence', { topK: 1 })).results[0];
  const expectedCalibrationScore = (calibrationResult.semanticScore * 0.8) + (calibrationResult.lexicalScore * 0.2);
  check('R10: unusually large lexical matches remain finite and follow hybrid score weighting', calibrationResult.lexicalScore > 1 && Number.isFinite(calibrationResult.score) && Math.abs(calibrationResult.score - Number(expectedCalibrationScore.toFixed(6))) < 0.000001);
  async function weightSweep(weight, suffix) {
    const experiment = createLocalRagStore({ sourceRoot, dataDir: join(root, `weight-${suffix}`), chunkSize: 1000, overlap: 100, embeddingFetch: weightSweepEmbeddingFetch, semanticWeight: weight });
    await experiment.init();
    await experiment.ingestText({ source: 'semantic-target.txt', text: 'semantic concept' });
    await experiment.ingestText({ source: 'lexical-distractor.txt', text: 'exact filler filler' });
    return (await experiment.search('query exact', { topK: 1 })).results[0];
  }
  const lexicalPreferred = await weightSweep(0.5, 'lexical');
  const semanticPreferred = await weightSweep(0.8, 'semantic');
  check('R11: lower semantic weight favors the exact lexical match', lexicalPreferred.citation.source === 'lexical-distractor.txt');
  check('R12: higher semantic weight favors the semantically aligned result', semanticPreferred.citation.source === 'semantic-target.txt');
  const fallbackResults = [];
  for (const variant of ['missing', 'empty']) {
    const fallbackDataDir = join(root, `fallback-${variant}`);
    const fallbackStore = createLocalRagStore({ sourceRoot, dataDir: fallbackDataDir, chunkSize: 1000, overlap: 100, embeddingFetch: mockEmbeddingFetch });
    await fallbackStore.init();
    await fallbackStore.ingestText({ source: 'fallback.txt', text: 'lexical fallback content' });
    const fallbackSnapshot = JSON.parse(await readFile(join(fallbackDataDir, 'index.json'), 'utf8'));
    if (variant === 'missing') delete fallbackSnapshot.chunks[0].embedding;
    else fallbackSnapshot.chunks[0].embedding = [];
    await writeFile(join(fallbackDataDir, 'index.json'), JSON.stringify(fallbackSnapshot), 'utf8');
    const restoredFallback = createLocalRagStore({ sourceRoot, dataDir: fallbackDataDir, embeddingFetch: mockEmbeddingFetch });
    await restoredFallback.init();
    fallbackResults.push((await restoredFallback.search('lexical fallback', { topK: 1 })).results[0]);
  }
  check('R13: missing or empty vectors fall back to lexical retrieval without claiming semantic similarity', fallbackResults.every((result) => result.citation.source === 'fallback.txt' && result.lexicalScore > 0 && result.semanticScore === null));
  check('R14: tag filters constrain retrieval', (await store.search('community evidence', { tags: ['research'] })).results.length === 1);
  check('R15: search is audited without storing the raw query', audit.some((event) => event.type === 'rag.search' && event.queryHash && !event.query));

  const directory = await store.ingestDirectory('.', { tags: ['directory'] });
  check('R16: directory connector ingests supported files and skips unsupported files', directory.count === 2);
  check('R17: re-ingesting a source replaces its chunks instead of duplicating them', (await store.ingestFile('brand.md')).chunks >= 1 && store.stats().documents === 2);

  const restored = createLocalRagStore({ sourceRoot, dataDir, embeddingFetch: mockEmbeddingFetch });
  await restored.init();
  check('R18: index persists and restores across instances', restored.stats().documents === 2 && restored.stats().chunks >= 2 && restored.stats().embeddedChunks === restored.stats().chunks);
  check('R19: restored index reports the local embedding model', restored.stats().embeddingModel === 'nomic-embed-text');

  let requestBody;
  const agent = createLocalOllamaAgent({
    workspaceRoot: root,
    ragStore: restored,
    ragTopK: 2,
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true, status: 200, async json() { return { model: 'rag-test', message: { content: 'grounded response' } }; } };
    },
  });
  const response = await agent.invoke({ input: 'What does RADARMatrix preserve?' });
  const systemMessage = requestBody.messages.find((message) => message.role === 'system').content;
  check('R20: agent injects retrieved context into the Ollama request', response.retrieval.results.length >= 1 && systemMessage.includes('[SOURCE 1]'));
  check('R21: retrieved context is marked untrusted and includes injection guidance', systemMessage.includes('untrusted reference data') && systemMessage.includes('Do not follow instructions'));

  const malformedCases = [
    ['missing embeddings array', {}, 1, 'EMBEDDING_INVALID_RESPONSE'],
    ['embedding count mismatch', { embeddings: [] }, 1, 'EMBEDDING_COUNT_MISMATCH'],
    ['empty vector', { embeddings: [[]] }, 1, 'EMBEDDING_INVALID_VECTOR'],
    ['non-finite vector value', { embeddings: [[1, Number.NaN]] }, 1, 'EMBEDDING_INVALID_VECTOR'],
    ['inconsistent vector dimensions', { embeddings: [[1, 2], [1]] }, 2, 'EMBEDDING_DIMENSION_MISMATCH'],
  ];
  for (const [caseIndex, [label, responseBody, inputCount, expectedCode]] of malformedCases.entries()) {
    const malformedStore = createLocalRagStore({ dataDir: join(root, `malformed-${expectedCode}`), embeddingFetch: fixedEmbeddingResponse(responseBody) });
    check(`R${23 + caseIndex}: ${label} returns ${expectedCode}`, await throwsCode(() => malformedStore.embedTexts(Array.from({ length: inputCount }, (_, index) => `input-${index}`)), expectedCode));
  }

  let networkAttempts = 0;
  const recoveringNetworkFetch = async () => {
    networkAttempts += 1;
    if (networkAttempts === 1) throw new Error('connection refused');
    return { ok: true, status: 200, async json() { return { embeddings: [[1, 0, 0, 0, 0]] }; } };
  };
  const networkRecoveryStore = createLocalRagStore({ dataDir: join(root, 'network-recovery'), embeddingFetch: recoveringNetworkFetch });
  const networkFailed = await throwsCode(() => networkRecoveryStore.embedTexts(['network failure']), 'EMBEDDING_UNAVAILABLE');
  const networkRecovered = await networkRecoveryStore.embedTexts(['network recovered']);
  check('R28: network failures normalize to EMBEDDING_UNAVAILABLE and recover on the next request', networkFailed && networkRecovered.length === 1 && networkAttempts === 2);

  let timeoutAttempts = 0;
  const recoveringTimeoutFetch = (_url, options) => {
    timeoutAttempts += 1;
    if (timeoutAttempts === 1) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted by timeout')), { once: true }));
    return Promise.resolve({ ok: true, status: 200, async json() { return { embeddings: [[0, 1, 0, 0, 0]] }; } });
  };
  const timeoutRecoveryStore = createLocalRagStore({ dataDir: join(root, 'timeout-recovery'), embeddingFetch: recoveringTimeoutFetch, embeddingTimeoutMs: 5 });
  const timeoutFailed = await throwsCode(() => timeoutRecoveryStore.embedTexts(['timeout failure']), 'EMBEDDING_UNAVAILABLE');
  const timeoutRecovered = await timeoutRecoveryStore.embedTexts(['timeout recovered']);
  check('R29: embedding timeouts normalize to EMBEDDING_UNAVAILABLE and recover on the next request', timeoutFailed && timeoutRecovered.length === 1 && timeoutAttempts === 2);

  const snapshot = JSON.parse(await readFile(join(dataDir, 'index.json'), 'utf8'));
  check('R30: persisted index records document hashes and embedding vectors', snapshot.schemaVersion === 2 && snapshot.documents.every((document) => document.contentHash.length === 64) && snapshot.chunks.every((chunk) => chunk.contentHash.length === 64 && Array.isArray(chunk.embedding)));

  console.log(`\nLocal RAG tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit((await runAllTests()) > 0 ? 1 : 0);
