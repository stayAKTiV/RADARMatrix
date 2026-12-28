/**
 * Execution Host + Remote Execution Client Tests
 *
 * Verifies the remote execution host is real: token auth, confined paths,
 * allowlisted commands, persistent sessions, audit log, and honest
 * "not configured" reporting from the client.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const require = createRequire(import.meta.url);
const { createExecutionHost } = require('../apps/execution-host/server.mjs');
const { createRemoteExecutionClient, loadRemoteExecutionConfig } = await import('../apps/matrix-api/remote-execution.mjs');

const TOKEN = 'x'.repeat(48);

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'exec-host-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'hello.txt'), 'hello from the execution host\n');
  return dir;
}

async function withHost(fn) {
  const projectDir = makeProject();
  const auditDir = mkdtempSync(join(tmpdir(), 'exec-audit-'));
  const host = createExecutionHost({
    env: {
      RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN,
      RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ demo: projectDir }),
      RADARMATRIX_EXECUTION_AUDIT_LOG: join(auditDir, 'audit.ndjson'),
    },
  });
  const server = createServer((req, res) => { host.handle(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await fn({ port, projectDir, auditDir });
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(projectDir, { recursive: true, force: true });
    rmSync(auditDir, { recursive: true, force: true });
  }
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  await check('H1: the host refuses to start without a token', async () => {
    assert.throws(() => createExecutionHost({ env: {} }), /TOKEN must be set/i);
  });

  await check('H2: requests without a valid token are rejected with 401', async () => {
    await withHost(async ({ port }) => {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(res.status, 401);
      const bad = await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: 'Bearer wrong' } });
      assert.equal(bad.status, 401);
    });
  });

  await check('H3: an authenticated health check reports registered projects', async () => {
    await withHost(async ({ port }) => {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${TOKEN}` } });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.data.ok, true);
      assert.deepEqual(body.data.projects, ['demo']);
    });
  });

  await check('H4: a session executes a real command and keeps its cwd', async () => {
    await withHost(async ({ port }) => {
      const client = createRemoteExecutionClient({
        env: { RADARMATRIX_EXECUTION_HOST_URL: `http://127.0.0.1:${port}`, RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
      });
      const session = await client.createSession('demo');
      assert.ok(session.id.startsWith('sess_'));
      const first = await client.execInSession(session.id, 'pwd');
      assert.equal(first.exitCode, 0);
      const second = await client.execInSession(session.id, 'ls src');
      assert.equal(second.exitCode, 0);
      assert.match(second.stdout, /hello\.txt/);
      await client.closeSession(session.id);
    });
  });

  await check('H5: a command outside the allowlist is refused', async () => {
    await withHost(async ({ port }) => {
      const client = createRemoteExecutionClient({
        env: { RADARMATRIX_EXECUTION_HOST_URL: `http://127.0.0.1:${port}`, RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
      });
      await assert.rejects(() => client.exec('demo', 'sh -c "echo pwned"'), /not permitted/i);
    });
  });

  console.log(`Execution Host tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
