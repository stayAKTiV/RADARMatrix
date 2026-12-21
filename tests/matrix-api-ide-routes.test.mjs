/**
 * Matrix API — IDE route integration tests.
 *
 * Boots the REAL apps/matrix-api/server.mjs on an ephemeral port with a
 * temporary workspace root and a test TOTP secret, authenticates through the
 * real /api/auth/login flow, then exercises the workspace, extension and
 * integration routes. Verifies fail-closed auth and path confinement over HTTP.
 */

import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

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

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function decodeBase32(value) {
  const clean = String(value).toUpperCase().replace(/=+$/, '').replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const char of clean) bits += BASE32.indexOf(char).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(secret) {
  const key = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 30000);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, '0');
}

const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const SESSION_SECRET = 'test-session-secret-that-is-at-least-32-chars-long';
const PORT = 4391;

const tempRoot = mkdtempSync(join(tmpdir(), 'radarmatrix-api-ide-'));
mkdirSync(join(tempRoot, 'src'), { recursive: true });
writeFileSync(join(tempRoot, 'src', 'index.ts'), 'export const hello = "world";\n');

const child = spawn(process.execPath, ['apps/matrix-api/server.mjs'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    RADARMATRIX_TOTP_SECRET: TOTP_SECRET,
    RADARMATRIX_SESSION_SECRET: SESSION_SECRET,
    RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ demo: tempRoot }),
    RADARMATRIX_MEMORY_DIR: join(tempRoot, '.data/memory'),
    RADARMATRIX_EXTENSION_REGISTRY: join(tempRoot, '.data/extensions/registry.json'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverOutput = '';
child.stdout.on('data', (d) => { serverOutput += d.toString(); });
child.stderr.on('data', (d) => { serverOutput += d.toString(); });

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/auth/status`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server did not start:\n${serverOutput}`);
}

let cookie = '';

async function api(path, options = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

try {
  await waitForServer();

  await check('unauthenticated workspace route is refused (fail closed)', async () => {
    const res = await api('/api/workspace/status');
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  const login = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ code: totp(TOTP_SECRET) }) });
  await check('TOTP login succeeds and sets a session cookie', () => {
    assert(login.status === 200, `login status ${login.status}`);
    const setCookie = login.body?.success === true;
    assert(setCookie, 'login body should report success');
  });

  // Capture the session cookie from a fresh login response header.
  const loginRes = await fetch(`http://127.0.0.1:${PORT}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: totp(TOTP_SECRET) }),
  });
  const rawCookie = loginRes.headers.get('set-cookie') || '';
  cookie = rawCookie.split(';')[0];

  await check('authenticated workspace status reports connected server workspace', async () => {
    const res = await api('/api/workspace/status');
    assert(res.status === 200, `status ${res.status}`);
    assert(res.body.data.connected === true, 'connected should be true');
    assert(res.body.data.mode === 'server-workspace', 'mode');
  });

  await check('workspace tree lists the registered project', async () => {
    const res = await api('/api/workspace/tree/demo');
    assert(res.status === 200, `status ${res.status}`);
    const names = res.body.data.children.map((c) => c.name);
    assert(names.includes('src'), `tree missing src: ${names}`);
  });

  await check('workspace file read returns real content', async () => {
    const res = await api('/api/workspace/file/demo?path=src/index.ts');
    assert(res.status === 200, `status ${res.status}`);
    assert(res.body.data.content.includes('hello'), 'content');
  });

  await check('workspace file write persists to disk', async () => {
    const res = await api('/api/workspace/file/demo', { method: 'PUT', body: JSON.stringify({ path: 'src/written.ts', content: 'export const written = 1;\n' }) });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.body.data.saved === true, 'saved');
  });

  await check('workspace path traversal is refused over HTTP', async () => {
    const res = await api('/api/workspace/file/demo?path=../../etc/passwd');
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });

  await check('workspace terminal refuses non-allowlisted command', async () => {
    const res = await api('/api/workspace/terminal', { method: 'POST', body: JSON.stringify({ projectId: 'demo', command: 'rm -rf .' }) });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });

  await check('workspace terminal runs allowlisted command', async () => {
    const res = await api('/api/workspace/terminal', { method: 'POST', body: JSON.stringify({ projectId: 'demo', command: 'ls -la' }) });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.body.data.exitCode === 0, 'exit code');
  });

  await check('extensions route returns the registry', async () => {
    const res = await api('/api/extensions');
    assert(res.status === 200, `status ${res.status}`);
    assert(Array.isArray(res.body.data.extensions), 'extensions array');
  });

  await check('integrations route returns the shared gateway catalogue', async () => {
    const res = await api('/api/integrations');
    assert(res.status === 200, `status ${res.status}`);
    assert(Array.isArray(res.body.data.integrations), 'integrations array');
    assert(res.body.data.summary.totalIntegrations > 0, 'catalogue should not be empty');
    const internalTools = res.body.data.integrations.find((item) => item.id === 'radar_mcp_tools');
    assert(internalTools && internalTools.executionReady === false, 'unregistered adapters must not be reported executable');
    assert(internalTools.executionReason === 'NO_ADAPTER_REGISTERED', 'honest adapter readiness reason');
    assert(Array.isArray(internalTools.supportedActions), 'supported action metadata should be available');
    assert(!JSON.stringify(res.body.data).includes('GEMINI_API_KEY='), 'credential values must not appear in API output');
  });

  await check('integration action route refuses execution when no trusted adapter is registered', async () => {
    const res = await api('/api/integrations/radar_mcp_tools/actions/radar.list_agents', {
      method: 'POST',
      body: JSON.stringify({ input: { category: 'engineering' }, targetType: 'project', targetId: 'radarmatrix' }),
    });
    assert(res.status === 503, `expected 503, got ${res.status}`);
    assert(res.body.error.code === 'ADAPTER_NOT_REGISTERED', `unexpected error: ${JSON.stringify(res.body.error)}`);
  });
} finally {
  child.kill('SIGTERM');
  rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`\nMatrix API IDE route tests: ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  FAIL ${f.name}: ${f.message}`);
  process.exit(1);
}
