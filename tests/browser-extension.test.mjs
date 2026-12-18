/**
 * Browser Extension & Task API Tests (RADARMatrix 2, Phase 7)
 *
 * Validates the WebExtensions foundation and the task submission API:
 *  - manifest security: MV3, minimum permissions, no broad host access, CSP
 *  - shared message validation between extension components
 *  - background security posture (no eval, no remote code, local imports only)
 *  - per-browser build output with honest Safari status
 *  - POST /api/tasks submits work to the agent loop with honest errors
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

const EXT_ROOT = resolve(import.meta.dirname, '../apps/browser-extension');
const TEXT = 'Research company market size and competitor analysis for a music brand';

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

function loadMessageValidator() {
  const source = readFileSync(join(EXT_ROOT, 'src/shared/messages.js'), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context.RADARMessages;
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

  // --- manifest security -----------------------------------------------------------
  const manifest = JSON.parse(readFileSync(join(EXT_ROOT, 'manifest.json'), 'utf8'));
  check('manifest is Manifest V3 with a service worker and popup', () => {
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.background.service_worker, 'src/background.js');
    assert.equal(manifest.action.default_popup, 'src/popup.html');
  });
  check('manifest requests minimum permissions and no broad host access', () => {
    assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage']);
    assert.deepEqual(manifest.host_permissions, []);
    assert.ok(!JSON.stringify(manifest).includes('<all_urls>'), 'no all-urls match patterns');
  });
  check('manifest has a restrictive CSP and no persistent content script', () => {
    assert.ok(manifest.content_security_policy.extension_pages.includes("script-src 'self'"));
    assert.equal(manifest.content_scripts, undefined, 'page context uses user-initiated injection only');
  });

  // --- message validation --------------------------------------------------------------
  const messages = loadMessageValidator();
  check('message validator accepts legitimate messages', () => {
    assert.equal(messages.validateMessage({ type: 'radar.ping' }).valid, true);
    assert.equal(messages.validateMessage({ type: 'radar.submitTask', text: 'do research', priority: 'P1' }).valid, true);
    assert.equal(messages.validateMessage({ type: 'radar.saveSettings', settings: { backendOrigin: 'https://x.example' } }).valid, true);
  });
  check('message validator rejects malformed or hostile messages', () => {
    assert.equal(messages.validateMessage(null).valid, false);
    assert.equal(messages.validateMessage({ type: 'evil.exec' }).valid, false);
    assert.equal(messages.validateMessage({ type: 'radar.submitTask', text: '' }).valid, false);
    assert.equal(messages.validateMessage({ type: 'radar.submitTask', text: 'x'.repeat(4001) }).valid, false);
    assert.equal(messages.validateMessage({ type: 'radar.submitTask', text: 'ok', priority: 'P9' }).valid, false);
    assert.equal(messages.validateMessage({ type: 'radar.saveSettings' }).valid, false);
  });

  // --- background security posture ---------------------------------------------------------
  const backgroundSource = readFileSync(join(EXT_ROOT, 'src/background.js'), 'utf8');
  check('background loads no remote code and uses no eval', () => {
    assert.ok(!backgroundSource.includes('eval('), 'no eval');
    assert.ok(!/importScripts\(["']https?:/.test(backgroundSource), 'no remote importScripts');
    assert.ok(backgroundSource.includes("importScripts('shared/messages.js')"), 'only the local shared validator is imported');
  });
  check('background enforces HTTPS backend origins (localhost excepted)', () => {
    assert.ok(backgroundSource.includes("url.protocol !== 'https:'"), 'HTTPS enforcement present');
  });

  // --- build --------------------------------------------------------------------------------
  const dir = mkdtempSync(join(tmpdir(), 'webext-'));
  await checkAsync('build produces chrome, edge and firefox packages with honest Safari status', async () => {
    const output = execFileSync(process.execPath, [join(EXT_ROOT, 'build.mjs'), '--backend-origin', 'https://radar.example.com'], { encoding: 'utf8' });
    const report = JSON.parse(output);
    assert.equal(report.built.length, 3);
    for (const target of ['chrome', 'edge', 'firefox']) {
      assert.ok(existsSync(join(EXT_ROOT, 'dist', target, 'manifest.json')), `${target} manifest must exist`);
      const built = JSON.parse(readFileSync(join(EXT_ROOT, 'dist', target, 'manifest.json'), 'utf8'));
      assert.deepEqual(built.host_permissions, ['https://radar.example.com/*']);
      assert.ok(!JSON.stringify(built).includes('<all_urls>'));
    }
    const firefox = JSON.parse(readFileSync(join(EXT_ROOT, 'dist', 'firefox', 'manifest.json'), 'utf8'));
    assert.ok(firefox.browser_specific_settings.gecko.id);
    assert.ok(report.safari.includes('NOT BUILT'), 'Safari compatibility must not be claimed');
    rmSync(join(EXT_ROOT, 'dist'), { recursive: true, force: true });
  });
  check('build without a backend origin emits no host permissions', () => {
    execFileSync(process.execPath, [join(EXT_ROOT, 'build.mjs')], { encoding: 'utf8' });
    const built = JSON.parse(readFileSync(join(EXT_ROOT, 'dist', 'chrome', 'manifest.json'), 'utf8'));
    assert.deepEqual(built.host_permissions, []);
    rmSync(join(EXT_ROOT, 'dist'), { recursive: true, force: true });
  });

  // --- POST /api/tasks -------------------------------------------------------------------------
  const dir2 = mkdtempSync(join(tmpdir(), 'task-api-'));
  const queue = createTaskQueue({ filePath: join(dir2, 'tasks.json'), random: () => 1 });
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, taskQueue: queue });
  const call = async (method, url, body = null, h = handler) => {
    const response = makeResponse();
    await h(makeRequest(method, url, body), response);
    return { status: response.statusCode, body: JSON.parse(response.body) };
  };
  await checkAsync('POST /api/tasks submits work into the agent loop', async () => {
    const result = await call('POST', '/api/tasks', { text: TEXT, input: { question: TEXT }, priority: 'P1' });
    assert.equal(result.status, 201);
    assert.equal(result.body.success, true);
    assert.equal(result.body.data.task.status, 'QUEUED');
    assert.equal(result.body.data.resolution.agentId, 'succubus_research_intelligence');
    assert.equal(queue.summary().total, 1);
  });
  await checkAsync('POST /api/tasks rejects unroutable work honestly', async () => {
    const result = await call('POST', '/api/tasks', { text: 'xyzzy qqqq vvvv' });
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'NO_AGENT_ASSIGNED');
    assert.equal(queue.summary().total, 1, 'rejected task must not enter the queue');
  });
  await checkAsync('POST /api/tasks is unavailable without a configured queue', async () => {
    const noQueueHandler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null });
    const result = await call('POST', '/api/tasks', { text: TEXT }, noQueueHandler);
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, 'TASK_QUEUE_UNAVAILABLE');
  });
  rmSync(dir2, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });

  console.log(`Browser extension & task API tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
