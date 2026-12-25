import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { LocalOllamaAgentError, createLocalOllamaAgent } = require('../apps/mcp-server/src/runtime/local-ollama-agent.cjs');

let passed = 0;
let failed = 0;
function check(name, condition) { if (condition) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } }
async function throwsCode(fn, code) {
  try { await fn(); return false; } catch (error) { return error instanceof LocalOllamaAgentError && error.code === code; }
}

function startMockOllama() {
  const requests = [];
  const responses = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body: raw });
    const next = responses.shift() || { status: 200, body: { model: 'mock-model', message: { content: 'default mock response' } } };
    response.statusCode = next.status;
    response.setHeader('content-type', next.contentType || 'application/json');
    response.end(typeof next.body === 'string' ? next.body : JSON.stringify(next.body));
  });
  return {
    server,
    requests,
    responses,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    async close() { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); },
  };
}

export async function runAllTests() {
  const mock = startMockOllama();
  const baseUrl = await mock.listen();
  const root = await mkdtemp(join(tmpdir(), 'radarmatrix-local-agent-http-'));
  const events = [];
  const agent = createLocalOllamaAgent({ baseUrl, model: 'mock-dolphin', workspaceRoot: root, audit: (event) => events.push(event) });

  try {
    mock.responses.push({ status: 200, body: { model: 'mock-dolphin', message: { content: 'mocked integration response' } } });
    const result = await agent.invoke({ input: 'Ping the mocked Ollama server', callerId: 'integration-operator', requestId: 'req_mock_1' });
    const request = mock.requests[0];
    const payload = JSON.parse(request.body);
    check('I1: sends a real HTTP POST to /api/chat', request.method === 'POST' && request.url === '/api/chat');
    check('I2: sends the configured model and non-streaming request', payload.model === 'mock-dolphin' && payload.stream === false);
    check('I3: sends the governed system prompt and user input', payload.messages[0].role === 'system' && payload.messages[1].content === 'Ping the mocked Ollama server');
    check('I4: returns the mocked assistant response', result.content === 'mocked integration response' && result.model === 'mock-dolphin');
    check('I5: records request and response audit events without prompt content', events.some((event) => event.type === 'local_agent.requested' && event.requestId === 'req_mock_1') && events.some((event) => event.type === 'local_agent.responded') && !JSON.stringify(events).includes('Ping the mocked Ollama server'));

    mock.responses.push({ status: 200, body: { model: 'mock-dolphin', message: {} } });
    check('I6: rejects a JSON response with missing assistant content', await throwsCode(() => agent.invoke({ input: 'missing content' }), 'OLLAMA_INVALID_RESPONSE'));

    mock.responses.push({ status: 200, body: '{not-json', contentType: 'application/json' });
    check('I7: rejects malformed JSON from the Ollama endpoint', await throwsCode(() => agent.invoke({ input: 'malformed response' }), 'OLLAMA_INVALID_RESPONSE'));

    mock.responses.push({ status: 503, body: { error: 'model unavailable' } });
    check('I8: normalizes an Ollama HTTP failure', await throwsCode(() => agent.invoke({ input: 'server failure' }), 'OLLAMA_HTTP_ERROR'));
    check('I9: audits failed HTTP and malformed responses', events.filter((event) => event.type === 'local_agent.failed').length >= 3);

    check('I10: approval is still required for a write after HTTP integration', await throwsCode(() => agent.writeToFile('approved.txt', 'nope', null), 'APPROVAL_REQUIRED'));
    await agent.writeToFile('approved.txt', 'yes', { approved: true });
    check('I11: approved write remains workspace-scoped', (await readFile(join(root, 'approved.txt'), 'utf8')) === 'yes');

    const unreachable = createLocalOllamaAgent({ baseUrl: 'http://127.0.0.1:1', workspaceRoot: root });
    check('I12: normalizes an unreachable Ollama endpoint', await throwsCode(() => unreachable.invoke({ input: 'network failure' }), 'OLLAMA_NETWORK_ERROR'));
  } finally {
    await mock.close();
  }

  console.log(`\nLocal Ollama HTTP integration tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit((await runAllTests()) > 0 ? 1 : 0);
