/**
 * Integration Gateway Live Health Probe Tests
 *
 * Verifies probes are real and honest: missing credentials are reported as
 * CREDENTIAL_MISSING (never a fabricated success), credential values never
 * appear in a result, and a real HTTP probe result drives the gateway state.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const health = require('../apps/mcp-server/src/runtime/integration-health.cjs');
const { createIntegrationGateway } = require('../apps/mcp-server/src/runtime/integration-gateway.cjs');

const SECRET = 'ghp_supersecretvalue1234567890abcdef';

function okFetch(status = 200) {
  return async () => ({ ok: status >= 200 && status < 300, status });
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  await check('I1: a missing credential is reported as CREDENTIAL_MISSING, not success', async () => {
    const result = await health.probeIntegration('cloudflare_workers_deploy', { env: {}, fetchImpl: okFetch() });
    assert.equal(result.available, false);
    assert.equal(result.credentialPresent, false);
    assert.equal(result.reason, 'CREDENTIAL_MISSING');
  });

  await check('I2: a credential value never appears in the probe result', async () => {
    const result = await health.probeIntegration('github_readonly', {
      env: { GITHUB_TOKEN: SECRET },
      fetchImpl: okFetch(),
    });
    assert.equal(result.credentialPresent, true);
    assert.equal(JSON.stringify(result).includes(SECRET), false);
  });

  await check('I3: a successful live probe reports available with latency', async () => {
    const result = await health.probeIntegration('github_readonly', {
      env: { GITHUB_TOKEN: SECRET },
      fetchImpl: okFetch(200),
    });
    assert.equal(result.available, true);
    assert.equal(result.reason, null);
    assert.ok(typeof result.latencyMs === 'number');
  });

  await check('I4: a non-2xx probe response is a failed check', async () => {
    const result = await health.probeIntegration('github_readonly', {
      env: { GITHUB_TOKEN: SECRET },
      fetchImpl: okFetch(401),
    });
    assert.equal(result.available, false);
    assert.equal(result.reason, 'PROBE_FAILED');
    assert.equal(result.httpStatus, 401);
  });

  await check('I5: a probe exception is reported as PROBE_ERROR, not success', async () => {
    const result = await health.probeIntegration('github_readonly', {
      env: { GITHUB_TOKEN: SECRET },
      fetchImpl: async () => { throw new Error('network down'); },
    });
    assert.equal(result.available, false);
    assert.equal(result.reason, 'PROBE_ERROR');
  });

  await check('I6: an integration with no probe is reported honestly', async () => {
    const result = await health.probeIntegration('web_research', { env: {}, fetchImpl: okFetch() });
    assert.equal(result.available, false);
    assert.equal(result.reason, 'NO_PROBE_IMPLEMENTED');
  });

  await check('I7: a passing probe moves the gateway integration to AVAILABLE', async () => {
    const gateway = createIntegrationGateway();
    const result = await health.probeIntegration('github_readonly', {
      env: { GITHUB_TOKEN: SECRET },
      fetchImpl: okFetch(200),
    });
    gateway.recordHealthCheck('github_readonly', { available: result.available, latencyMs: result.latencyMs, detail: result.detail });
    const record = gateway.list().find((r) => r.id === 'github_readonly');
    assert.equal(record.connectionState, 'AVAILABLE');
    assert.equal(record.lifecycleState, 'AVAILABLE');
  });

  await check('I8: a failing probe moves the gateway integration to UNAVAILABLE', async () => {
    const gateway = createIntegrationGateway();
    gateway.recordHealthCheck('github_readonly', { available: true, latencyMs: 5, detail: 'ok' });
    gateway.recordHealthCheck('github_readonly', { available: false, latencyMs: 5, detail: 'down' });
    const record = gateway.list().find((r) => r.id === 'github_readonly');
    assert.equal(record.connectionState, 'UNAVAILABLE');
    assert.equal(record.lifecycleState, 'UNAVAILABLE');
  });

  await check('I9: probeAll covers every integration with a probe', async () => {
    const results = await health.probeAll({ env: {}, fetchImpl: okFetch(200) });
    assert.ok(results.length >= 5);
    assert.ok(results.every((r) => typeof r.integrationId === 'string'));
  });

  console.log(`Integration Health tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
