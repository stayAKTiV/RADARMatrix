/**
 * Execution Host — confinement, files, audit, honest status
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

  await check('H6: path traversal is refused', async () => {
    await withHost(async ({ port }) => {
      const client = createRemoteExecutionClient({
        env: { RADARMATRIX_EXECUTION_HOST_URL: `http://127.0.0.1:${port}`, RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
      });
      await assert.rejects(() => client.readFile('demo', '../../etc/passwd'), /traversal|outside/i);
    });
  });

  await check('H7: file read and write work inside the project root', async () => {
    await withHost(async ({ port }) => {
      const client = createRemoteExecutionClient({
        env: { RADARMATRIX_EXECUTION_HOST_URL: `http://127.0.0.1:${port}`, RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
      });
      const read = await client.readFile('demo', 'src/hello.txt');
      assert.match(read.content, /hello from the execution host/);
      await client.writeFile('demo', 'src/new.txt', 'written by the host');
      const again = await client.readFile('demo', 'src/new.txt');
      assert.equal(again.content, 'written by the host');
    });
  });

  await check('H8: every action is written to the audit log', async () => {
    await withHost(async ({ port, auditDir }) => {
      const client = createRemoteExecutionClient({
        env: { RADARMATRIX_EXECUTION_HOST_URL: `http://127.0.0.1:${port}`, RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
      });
      await client.exec('demo', 'pwd');
      const auditFile = join(auditDir, 'audit.ndjson');
      assert.ok(existsSync(auditFile));
      const lines = readFileSync(auditFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(lines.some((l) => l.action === 'exec' && l.command === 'pwd'));
    });
  });

  await check('H9: the client reports not-configured honestly', async () => {
    const config = loadRemoteExecutionConfig({});
    assert.equal(config.configured, false);
    const client = createRemoteExecutionClient({ env: {} });
    const health = await client.health();
    assert.equal(health.configured, false);
    assert.equal(health.reachable, false);
    assert.equal(health.reason, 'REMOTE_HOST_NOT_CONFIGURED');
    await assert.rejects(() => client.exec('demo', 'pwd'), /No remote execution host is configured/i);
  });

  await check('H10: the client reports an unreachable host honestly', async () => {
    const client = createRemoteExecutionClient({
      env: { RADARMATRIX_EXECUTION_HOST_URL: 'http://127.0.0.1:1', RADARMATRIX_EXECUTION_HOST_TOKEN: TOKEN },
    });
    const health = await client.health();
    assert.equal(health.configured, true);
    assert.equal(health.reachable, false);
    assert.equal(health.reason, 'REMOTE_HOST_UNREACHABLE');
  });

  console.log(`Execution Host confinement tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
