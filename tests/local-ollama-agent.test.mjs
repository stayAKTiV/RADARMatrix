import { createRequire } from 'node:module';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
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

export async function runAllTests() {
  const root = await mkdtemp(join(tmpdir(), 'radarmatrix-local-agent-'));
  const calls = [];
  const events = [];
  const agent = createLocalOllamaAgent({
    workspaceRoot: root,
    model: 'test-local-model',
    fetchImpl: async (url, options) => {
      calls.push({ url, options: JSON.parse(options.body) });
      return { ok: true, status: 200, async json() { return { model: 'test-local-model', message: { content: 'Local response' } }; } };
    },
    audit: (event) => events.push(event),
  });

  const response = await agent.invoke({ input: 'Hello local model', callerId: 'operator_1' });
  check('L1: invokes the configured local Ollama endpoint', calls[0].url === 'http://127.0.0.1:11434/api/chat');
  check('L2: request is non-streaming and uses the configured model', calls[0].options.stream === false && calls[0].options.model === 'test-local-model');
  check('L3: assistant content is returned', response.content === 'Local response' && typeof response.traceId === 'string');
  check('L4: model output cannot claim a side effect', events.some((event) => event.type === 'local_agent.responded' && event.sideEffectsPerformed === false));

  await writeFile(join(root, 'note.txt'), 'hello');
  const read = await agent.readFromFile('note.txt');
  check('L5: reads files inside the workspace', read.content === 'hello');
  check('L6: rejects absolute paths', await throwsCode(() => agent.readFromFile('/etc/passwd'), 'PATH_OUTSIDE_WORKSPACE'));
  check('L7: rejects traversal paths', await throwsCode(() => agent.readFromFile('../outside.txt'), 'PATH_OUTSIDE_WORKSPACE'));
  check('L8: write requires explicit approval', await throwsCode(() => agent.writeToFile('draft.txt', 'draft', null), 'APPROVAL_REQUIRED'));
  await agent.writeToFile('draft.txt', 'approved draft', { approved: true });
  check('L9: approved write stays inside the workspace', (await readFile(join(root, 'draft.txt'), 'utf8')) === 'approved draft');
  check('L10: tools are bounded to read and write only', Object.keys(response.tools).sort().join(',') === 'readFromFile,writeToFile');
  check('L11: invalid input is rejected', await throwsCode(() => agent.invoke({ input: '' }), 'INVALID_INPUT'));

  console.log(`\nLocal Ollama agent tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit((await runAllTests()) > 0 ? 1 : 0);
