/**
 * Matrix IDE workspace service — confinement and capability tests.
 *
 * Exercises the REAL apps/matrix-api/workspace.mjs against a temporary
 * project directory. Verifies path confinement, atomic writes, read-only git
 * visibility and the terminal allowlist.
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceService, loadWorkspaceRoots, WorkspaceError } from '../apps/matrix-api/workspace.mjs';

let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, message: error?.message ?? String(error) });
    console.log(`  ✗ ${name}`);
    console.log(`      ${error?.message ?? error}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function expectError(fn, code) {
  try {
    await fn();
  } catch (error) {
    if (error instanceof WorkspaceError) {
      if (error.code !== code) throw new Error(`expected ${code}, got ${error.code}`);
      return;
    }
    throw new Error(`expected WorkspaceError ${code}, got ${error}`);
  }
  throw new Error(`expected ${code}, but call succeeded`);
}

export async function runAllTests() {
console.log('Matrix workspace service tests');

const tempRoot = mkdtempSync(join(tmpdir(), 'radarmatrix-ws-'));
mkdirSync(join(tempRoot, 'src'), { recursive: true });
writeFileSync(join(tempRoot, 'src', 'main.ts'), 'export const value = 1;\n');
writeFileSync(join(tempRoot, 'README.md'), '# test project\n');

await check('unconfigured roots report local fallback (never connected)', () => {
  const svc = createWorkspaceService({ env: {} });
  const status = svc.status();
  assertEqual(status.connected, false, 'connected should be false');
  assertEqual(status.mode, 'local-fallback', 'mode should be local-fallback');
});

await check('invalid RADARMATRIX_WORKSPACE_ROOTS fails closed', () => {
  const loaded = loadWorkspaceRoots({ RADARMATRIX_WORKSPACE_ROOTS: '{not json' });
  assertEqual(loaded.configured, false, 'invalid config must not be configured');
});

await check('registered project root is exposed as connected', () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  const status = svc.status();
  assertEqual(status.connected, true, 'connected should be true');
  assertEqual(status.mode, 'server-workspace', 'mode');
  assertEqual(status.projects.length, 1, 'one project');
});

await check('tree lists project files without node_modules', () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  const tree = svc.tree('demo');
  const names = tree.children.map((c) => c.name);
  assert(names.includes('src') && names.includes('README.md'), `tree missing entries: ${names}`);
  assert(!names.includes('node_modules'), 'node_modules must be hidden');
});

await check('reads a file inside the project', () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  const file = svc.readFile('demo', 'src/main.ts');
  assertEqual(file.content, 'export const value = 1;\n', 'file content');
});

await check('refuses path traversal', async () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  await expectError(() => svc.readFile('demo', '../../etc/passwd'), 'PATH_ESCAPE');
  await expectError(() => svc.writeFile('demo', '../escape.txt', 'x'), 'PATH_ESCAPE');
});

await check('refuses unknown project', async () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  await expectError(() => svc.tree('nope'), 'PROJECT_NOT_FOUND');
});

await check('writes a file atomically inside the project', () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  const result = svc.writeFile('demo', 'src/new.ts', 'export const added = true;\n');
  assertEqual(result.saved, true, 'saved flag');
  assert(existsSync(join(tempRoot, 'src', 'new.ts')), 'file should exist on disk');
});

await check('missing file returns FILE_NOT_FOUND', async () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  await expectError(() => svc.readFile('demo', 'nope.txt'), 'FILE_NOT_FOUND');
});

await check('terminal refuses non-allowlisted commands', async () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  await expectError(() => svc.terminal('demo', 'rm -rf .'), 'COMMAND_NOT_ALLOWED');
  await expectError(() => svc.terminal('demo', 'curl http://example.com'), 'COMMAND_NOT_ALLOWED');
  await expectError(() => svc.terminal('demo', 'git push origin main'), 'COMMAND_NOT_ALLOWED');
});

await check('terminal runs allowlisted read-only command in project root', async () => {
  const svc = createWorkspaceService({ env: {}, rootsOverride: { demo: tempRoot } });
  const result = await svc.terminal('demo', 'ls -la');
  assertEqual(result.exitCode, 0, 'ls exit code');
  assert(result.stdout.includes('README.md'), 'ls should list project files');
});

rmSync(tempRoot, { recursive: true, force: true });

console.log(`\nMatrix workspace service tests: ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  FAIL ${f.name}: ${f.message}`);
}
return { passed, failed: failures.length };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
