/**
 * Matrix API route boundary integration test.
 * Exercises the real HTTP server with founder authentication deliberately unconfigured and
 * verifies that every protected route fails closed (no legacy TOTP bypass).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const port = 4391;
const tempRoot = mkdtempSync(join(tmpdir(), 'radarmatrix-api-access-'));
const child = spawn(process.execPath, ['apps/matrix-api/server.mjs'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUD: '',
    CF_ACCESS_ALLOWED_EMAIL: '',
    RADARMATRIX_MEMORY_DIR: join(tempRoot, '.data/memory'),
    RADARMATRIX_EXTENSION_REGISTRY: join(tempRoot, '.data/extensions/registry.json'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (data) => { output += data.toString(); });
child.stderr.on('data', (data) => { output += data.toString(); });

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API did not start: ${output}`);
}

try {
  await waitForServer();
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  if (health.status !== 200) throw new Error(`health expected 200, got ${health.status}`);

  const protectedPaths = [
    '/api/status',
    '/api/agents',
    '/api/skills',
    '/api/knowledge',
    '/api/connections',
    '/api/memory',
    '/api/workspace/status',
    '/api/extensions',
    '/api/integrations',
    '/api/composio/status',
    '/api/composio/connections',
    '/api/composio/connect',
    '/api/composio/session',
    '/api/composio/search',
    '/api/composio/execute',
  ];
  for (const path of protectedPaths) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    if (response.status !== 503) {
      throw new Error(`${path}: expected 503 when founder auth is unconfigured, got ${response.status}`);
    }
  }

  const legacyLogin = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: 'test-only' }) });
  if (legacyLogin.status !== 503) throw new Error(`founder login must fail closed when secrets are unconfigured; got ${legacyLogin.status}`);
  const legacyBody = await legacyLogin.json();
  if (legacyBody?.error?.code !== 'AUTH_NOT_CONFIGURED') {
    throw new Error(`founder login returned the wrong fail-closed error: ${legacyBody?.error?.code || 'missing code'}`);
  }

  console.log(`Matrix API founder-auth boundary tests: ${protectedPaths.length + 2} passed`);
} finally {
  child.kill('SIGTERM');
  rmSync(tempRoot, { recursive: true, force: true });
}
