/**
 * Model Invocation Receipts & Provider Lifecycle Tests (directive: Phase C)
 *
 * Covers: append-only hash-chained receipts, receipt on success/failure,
 * no secret or prompt leakage, provider lifecycle states (REGISTERED ->
 * CONFIGURED -> AVAILABLE / FAILED), and honest reporting when no provider
 * is configured.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const modelProvider = require('../apps/mcp-server/src/runtime/model-provider.cjs');
const { createModelReceiptLog } = require('../apps/mcp-server/src/runtime/model-receipts.cjs');

const SECRET = 'sk-test-secret-value-1234567890';

const gatewayEnv = {
  RADARMATRIX_MODEL_GATEWAY_ENABLED: 'true',
  RADARMATRIX_MODEL_GATEWAY_MODE: 'staging',
  RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true',
  RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'openai',
};

function fakeFetchOk() {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }, model: 'test-model' }),
    text: async () => '',
  });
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

  const dir = mkdtempSync(join(tmpdir(), 'model-receipts-'));
  const receiptPath = join(dir, 'receipts.jsonl');

  check('R1: receipt log is append-only and hash-chained', () => {
    const log = createModelReceiptLog({ filePath: receiptPath });
    log.record({ providerId: 'openai', model: 'gpt-x', invoked: true, latencyMs: 12, usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }, attempts: [{ ok: true }] });
    log.record({ providerId: 'openai', model: 'gpt-x', invoked: false, reason: 'ALL_PROVIDERS_FAILED', attempts: [{ ok: false, code: 'TIMEOUT' }] });
    const verification = log.verify();
    assert.equal(verification.intact, true);
    assert.equal(verification.records, 2);
    const records = log.list();
    assert.equal(records[0].invoked, true);
    assert.equal(records[0].usage.totalTokens, 8);
    assert.equal(records[1].invoked, false);
    assert.equal(records[1].attemptCodes[0], 'TIMEOUT');
  });

  check('R2: receipts never contain prompt text, output or credentials', () => {
    const log = createModelReceiptLog({ filePath: receiptPath });
    const record = log.record({ providerId: 'openai', model: 'gpt-x', invoked: true, latencyMs: 1, attempts: [{ ok: true }] });
    const serialized = JSON.stringify(record);
    assert.ok(!serialized.includes(SECRET));
    assert.ok(!('content' in record));
    assert.ok(!('prompt' in record));
  });

  await checkAsync('R3: successful invocation records a receipt with provider, model and usage', async () => {
    const log = createModelReceiptLog({ filePath: join(dir, 'r3.jsonl') });
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: { ...gatewayEnv, OPENAI_API_KEY: SECRET },
      fetchImpl: fakeFetchOk(),
      receiptLog: log,
      taskId: 'task_1',
      agentId: 'radar_master_agent',
    });
    assert.equal(result.invoked, true);
    const records = log.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].invoked, true);
    assert.equal(records[0].taskId, 'task_1');
    assert.equal(records[0].agentId, 'radar_master_agent');
    assert.ok(records[0].providerId);
    assert.ok(!JSON.stringify(records).includes(SECRET), 'receipt must never contain the credential');
  });

  await checkAsync('R4: failed invocation records an honest failure receipt', async () => {
    const log = createModelReceiptLog({ filePath: join(dir, 'r4.jsonl') });
    const failingFetch = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => 'error' });
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: { ...gatewayEnv, OPENAI_API_KEY: SECRET },
      fetchImpl: failingFetch,
      receiptLog: log,
    });
    assert.equal(result.invoked, false);
    const records = log.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].invoked, false);
    assert.equal(records[0].reason, 'ALL_PROVIDERS_FAILED');
  });

  check('R5: provider lifecycle reports REGISTERED when unconfigured, CONFIGURED when key set', () => {
    const unconfigured = modelProvider.providerLifecycle({ env: {} });
    assert.equal(unconfigured.providers.filter((p) => !p.keyless).every((p) => p.lifecycle === 'REGISTERED'), true);
    assert.equal(unconfigured.providers.filter((p) => p.keyless).every((p) => p.lifecycle === 'CONFIGURED'), true);
    const configured = modelProvider.providerLifecycle({ env: { OPENAI_API_KEY: SECRET } });
    const openai = configured.providers.find((p) => p.id === 'openai');
    assert.equal(openai.lifecycle, 'CONFIGURED');
    assert.equal(openai.configured, true);
    assert.ok(!JSON.stringify(configured).includes(SECRET), 'lifecycle must never expose credential values');
  });

  check('R6: provider lifecycle becomes AVAILABLE only after a successful receipt, FAILED after a failed one', () => {
    const ok = modelProvider.providerLifecycle({ env: { OPENAI_API_KEY: SECRET }, receipts: [{ providerId: 'openai', invoked: true }] });
    assert.equal(ok.providers.find((p) => p.id === 'openai').lifecycle, 'AVAILABLE');
    const bad = modelProvider.providerLifecycle({ env: { OPENAI_API_KEY: SECRET }, receipts: [{ providerId: 'openai', invoked: false }] });
    assert.equal(bad.providers.find((p) => p.id === 'openai').lifecycle, 'FAILED');
  });

  rmSync(dir, { recursive: true, force: true });
  console.log(`Model receipt & lifecycle tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
