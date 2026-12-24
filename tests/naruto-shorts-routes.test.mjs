/**
 * Route tests for the Naruto Shippuden Shorts operations surface.
 *
 * These boot the real Matrix API server and assert the read-only routes. The
 * server requires Cloudflare Access to be configured before any /api/ route
 * answers, so the test asserts the guard is in place rather than bypassing it —
 * an unauthenticated caller must never see channel or ledger data.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function startServer({ port, storePath }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [resolve(repoRoot, 'apps/matrix-api/server.mjs')], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        RADARMATRIX_SHORTS_STORE: storePath,
        // Deliberately no Cloudflare Access config: the guard must refuse.
        RADARMATRIX_RUNTIME_MODE: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes('listening on')) resolvePromise(child);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', rejectPromise);
    child.on('exit', (code) => {
      if (!output.includes('listening on')) rejectPromise(new Error(`server exited ${code}: ${output.slice(-800)}`));
    });
    setTimeout(() => rejectPromise(new Error(`server did not start: ${output.slice(-800)}`)), 20_000);
  });
}

test('shorts ops routes are guarded and never expose data without founder auth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-api-'));
  const port = 39_000 + Math.floor(Math.random() * 500);
  let child;
  try {
    child = await startServer({ port, storePath: join(dir, 'ops.json') });

    for (const path of ['/api/shorts/ops', '/api/shorts/publishes', '/api/shorts/analytics', '/api/shorts/naruto-fights']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      const payload = await response.json();
      assert.equal(payload.success, false, `${path} must not succeed without auth`);
      // Either the guard is unconfigured (503) or it rejects the caller (401).
      assert.ok([401, 503].includes(response.status), `${path} returned ${response.status}`);
      assert.ok(
        ['ACCESS_AUTH_NOT_CONFIGURED', 'ACCESS_REQUIRED'].includes(payload.error?.code),
        `${path} returned ${payload.error?.code}`
      );
      // No channel, ledger or analytics data may leak.
      assert.equal(payload.data, undefined, `${path} leaked data`);
    }

    // The public liveness endpoint stays public and exposes nothing sensitive.
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    const healthPayload = await health.json();
    assert.equal(health.status, 200);
    assert.equal(healthPayload.data.ok, true);
    assert.equal(healthPayload.data.service, 'radarmatrix-api');
  } finally {
    if (child) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});
