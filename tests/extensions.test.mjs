/**
 * Extension Ecosystem Tests (RADARMatrix 2, Phase 6)
 *
 * Validates the controlled extension registry:
 *  - governed lifecycle with legal transitions only
 *  - permission review required before enabling
 *  - high-risk permissions require explicit approval
 *  - unverified third-party extensions can never be enabled or trusted
 *  - no extension code is ever executed (executable: false everywhere)
 *  - durable registry state and the admin HTTP endpoints
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createExtensionRegistry, EXTENSION_LIFECYCLE, PERMISSIONS } = require('../apps/mcp-server/src/runtime/extensions.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

function makeRequest(method, url, body = null) {
  const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'admin_123' };
  return request;
}
function makeResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body || ''; },
  };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  const dir = mkdtempSync(join(tmpdir(), 'extensions-'));
  const filePath = join(dir, 'extensions.json');
  const registry = createExtensionRegistry({ filePath });

  // --- seed and lifecycle ---------------------------------------------------------
  check('seed catalogue is discovered with controlled lifecycle', () => {
    assert.deepEqual(registry.list().map((e) => e.lifecycle), ['DISCOVERED', 'DISCOVERED', 'DISCOVERED']);
    assert.deepEqual(EXTENSION_LIFECYCLE, ['DISCOVERED', 'REVIEWED', 'INSTALLED', 'CONFIGURED', 'ENABLED', 'DISABLED', 'REMOVED']);
  });
  check('illegal transitions are refused', () => {
    assert.throws(() => registry.install('radar-laboratory', { actorId: 'admin' }), (e) => e.code === 'ILLEGAL_TRANSITION');
    assert.throws(() => registry.enable('radar-laboratory', { actorId: 'admin' }), (e) => e.code === 'ILLEGAL_TRANSITION');
  });
  check('full governed path: review → install → configure → enable', () => {
    registry.review('radar-laboratory', { actorId: 'admin', note: 'internal tool reviewed' });
    registry.install('radar-laboratory', { actorId: 'admin' });
    registry.configure('radar-laboratory', { actorId: 'admin', configuration: { mode: 'propose-only' } });
    const enabled = registry.enable('radar-laboratory', { actorId: 'admin' });
    assert.equal(enabled.lifecycle, 'ENABLED');
    assert.ok(enabled.enabledAt);
    assert.ok(enabled.history.some((h) => h.to === 'ENABLED' && h.from === 'CONFIGURED'));
  });
  check('disable and re-enable follow the lifecycle', () => {
    const disabled = registry.disable('radar-laboratory', { actorId: 'admin' });
    assert.equal(disabled.lifecycle, 'DISABLED');
    const reenabled = registry.enable('radar-laboratory', { actorId: 'admin' });
    assert.equal(reenabled.lifecycle, 'ENABLED');
  });
  check('registry state is durable across instances', () => {
    const reloaded = createExtensionRegistry({ filePath });
    assert.equal(reloaded.get('radar-laboratory').lifecycle, 'ENABLED');
  });

  // --- permission model -------------------------------------------------------------
  check('enable without permission review is refused', () => {
    const reg2 = createExtensionRegistry({ filePath: join(dir, 'ext2.json') });
    reg2.review('radar-agent-loop', { actorId: 'admin' });
    reg2.install('radar-agent-loop', { actorId: 'admin' });
    reg2.configure('radar-agent-loop', { actorId: 'admin' });
    // radar-agent-loop requests tasks.write (medium) only — no high risk, so
    // enable works after review. Use a high-risk extension for the gate.
    reg2.discover({ id: 'ext-high-risk', name: 'High Risk Extension', trustLevel: 'custom', requestedPermissions: ['agents.execute'] });
    reg2.review('ext-high-risk', { actorId: 'admin' });
    reg2.install('ext-high-risk', { actorId: 'admin' });
    reg2.configure('ext-high-risk', { actorId: 'admin' });
    assert.throws(() => reg2.enable('ext-high-risk', { actorId: 'admin' }), (e) => e.code === 'APPROVAL_REQUIRED');
    const enabled = reg2.enable('ext-high-risk', { actorId: 'admin', approval: { approved: true, approvedBy: 'founder' } });
    assert.equal(enabled.lifecycle, 'ENABLED');
    assert.deepEqual(enabled.approval.permissions, ['agents.execute']);
  });
  check('permission vocabulary is controlled and risk-classified', () => {
    assert.equal(PERMISSIONS['agents.execute'], 'high');
    assert.equal(PERMISSIONS['knowledge.read'], 'low');
    assert.throws(() => registry.discover({ id: 'x', name: 'X', requestedPermissions: ['eval.arbitrary'] }), (e) => e.code === 'UNKNOWN_PERMISSION');
  });

  // --- trust boundary -----------------------------------------------------------------
  check('unverified third-party extensions can never be enabled', () => {
    const reg3 = createExtensionRegistry({ filePath: join(dir, 'ext3.json') });
    reg3.discover({ id: 'ext-untrusted', name: 'Untrusted Package', trustLevel: 'unverified_third_party', requestedPermissions: ['knowledge.read'] });
    reg3.review('ext-untrusted', { actorId: 'admin' });
    reg3.install('ext-untrusted', { actorId: 'admin' });
    reg3.configure('ext-untrusted', { actorId: 'admin' });
    assert.throws(() => reg3.enable('ext-untrusted', { actorId: 'admin' }), (e) => e.code === 'EXTENSION_UNTRUSTED');
  });
  check('no extension is ever executable from this registry', () => {
    assert.ok(registry.list().every((e) => e.executable === false));
    const review = registry.permissionReview();
    assert.ok(review.every((e) => e.executable === false));
  });
  check('removal requires disabling an enabled extension first', () => {
    assert.throws(() => registry.remove('radar-laboratory', { actorId: 'admin' }), (e) => e.code === 'MUST_DISABLE_FIRST');
    registry.disable('radar-laboratory', { actorId: 'admin' });
    const removed = registry.remove('radar-laboratory', { actorId: 'admin' });
    assert.equal(removed.lifecycle, 'REMOVED');
  });

  // --- endpoints ---------------------------------------------------------------------------
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, extensions: registry });
  await checkAsync('extension endpoints drive the governed lifecycle', async () => {
    const call = async (method, url, body = null) => {
      const response = makeResponse();
      await handler(makeRequest(method, url, body), response);
      return { status: response.statusCode, body: JSON.parse(response.body) };
    };
    // radar-agent-loop is DISCOVERED in this registry instance.
    let result = await call('POST', '/api/admin/extensions/radar-agent-loop/review', { note: 'reviewed via API' });
    assert.equal(result.status, 200);
    result = await call('POST', '/api/admin/extensions/radar-agent-loop/install', {});
    assert.equal(result.status, 200);
    result = await call('POST', '/api/admin/extensions/radar-agent-loop/configure', { configuration: {} });
    assert.equal(result.status, 200);
    result = await call('POST', '/api/admin/extensions/radar-agent-loop/enable', {});
    assert.equal(result.status, 200);
    assert.equal(result.body.data.lifecycle, 'ENABLED');
    // Actor identity comes from the caller header, never the body.
    result = await call('POST', '/api/admin/extensions/radar-agent-loop/disable', { actorId: 'spoofed' });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.lifecycle, 'DISABLED');
    const list = await call('GET', '/api/admin/extensions');
    assert.equal(list.status, 200);
    assert.ok(list.body.data.extensions.every((e) => e.executable === false));
    const permissions = await call('GET', '/api/admin/extensions/permissions');
    assert.equal(permissions.status, 200);
    assert.ok(Array.isArray(permissions.body.data));
  });
  await checkAsync('discover endpoint registers new extensions with validation', async () => {
    const call = async (method, url, body = null) => {
      const response = makeResponse();
      await handler(makeRequest(method, url, body), response);
      return { status: response.statusCode, body: JSON.parse(response.body) };
    };
    const ok = await call('POST', '/api/admin/extensions/discover', { id: 'ext-api', name: 'API Discovered', trustLevel: 'development' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.lifecycle, 'DISCOVERED');
    const bad = await call('POST', '/api/admin/extensions/discover', { id: 'ext-bad', name: 'Bad', requestedPermissions: ['eval.arbitrary'] });
    assert.equal(bad.status, 400);
  });

  rmSync(dir, { recursive: true, force: true });

  console.log(`Extension ecosystem tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
