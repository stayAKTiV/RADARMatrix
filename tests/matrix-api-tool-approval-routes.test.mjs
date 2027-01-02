/**
 * Matrix API governed tool-approval route test.
 *
 * Starts the real HTTP server with a bearer API key configured and exercises
 * the radar.browser_automation approval surface end to end:
 *   POST /api/tools/request -> pending
 *   POST /api/tools/approvals/:id/approve -> approved
 *   POST /api/tools/approvals/:id/complete -> executed
 * plus the fail-closed cases (invalid action, unapproved completion, replay).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const port = 4397;
const tempRoot = mkdtempSync(join(tmpdir(), 'radarmatrix-tool-approval-'));
const apiKey = `remRADARbyREMsince2019_${'a'.repeat(64)}`;

const child = spawn(process.execPath, ['apps/matrix-api/server.mjs'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUD: '',
    CF_ACCESS_ALLOWED_EMAIL: '',
    RADARMATRIX_API_KEY: apiKey,
    RADARMATRIX_SESSION_SECRET: 's'.repeat(48),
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

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}

async function call(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

try {
  await waitForServer();

  const unauth = await fetch(`http://127.0.0.1:${port}/api/tools/approvals`);
  check('R1: the approval surface requires authentication', unauth.status === 401);
  const unauthChat = await fetch(`http://127.0.0.1:${port}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'must not execute anonymously' }),
  });
  check('R1b: legacy chat requires founder authentication', unauthChat.status === 401);

  const invalid = await call('POST', '/api/tools/request', {
    tool: 'radar.browser_automation',
    params: { action: 'browser.tab.open', url: 'file:///etc/passwd' },
  });
  check('R2: a non-http URL is rejected with INVALID_URL', invalid.status === 400 && invalid.body?.error?.code === 'INVALID_URL');

  const requested = await call('POST', '/api/tools/request', {
    tool: 'radar.browser_automation',
    params: { action: 'browser.screenshot', tabId: 'tab-1' },
    workspace_id: 'w_dev',
  });
  const approvalId = requested.body?.data?.approval_id;
  check('R3: a valid request is recorded as pending and not executed', requested.status === 200 && requested.body?.data?.status === 'pending' && requested.body?.data?.executed === false);
  check('R4: the request returns an approval id', typeof approvalId === 'string' && approvalId.startsWith('approval_'));

  const early = await call('POST', `/api/tools/approvals/${approvalId}/complete`, { ok: true });
  check('R5: an unapproved request cannot be completed', early.status === 409 && early.body?.error?.code === 'APPROVAL_NOT_APPROVED');

  const approved = await call('POST', `/api/tools/approvals/${approvalId}/approve`, {});
  check('R6: approval moves the record to approved', approved.status === 200 && approved.body?.data?.status === 'approved');

  const completed = await call('POST', `/api/tools/approvals/${approvalId}/complete`, { ok: true, summary: 'screenshot captured' });
  check('R7: completion records the outcome', completed.status === 200 && completed.body?.data?.status === 'executed' && completed.body?.data?.execution?.ok === true);

  const replay = await call('POST', `/api/tools/approvals/${approvalId}/complete`, { ok: true });
  check('R8: completion cannot be replayed', replay.status === 409 && replay.body?.error?.code === 'ALREADY_COMPLETED');

  const listed = await call('GET', '/api/tools/approvals');
  check('R9: the approval list includes the closed record', listed.status === 200 && listed.body?.data?.approvals?.some((item) => item.id === approvalId && item.status === 'executed'));

  const fetched = await call('GET', `/api/tools/approvals/${approvalId}`);
  check('R10: a single approval can be read back', fetched.status === 200 && fetched.body?.data?.id === approvalId);

  const missing = await call('GET', '/api/tools/approvals/approval_missing');
  check('R11: an unknown approval id is a 404', missing.status === 404);

  console.log(`\nMatrix API tool-approval route tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  rmSync(tempRoot, { recursive: true, force: true });
}
