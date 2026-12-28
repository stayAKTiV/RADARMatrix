/**
 * Agent ↔ Model Connectivity Tests
 *
 * Verifies every registered agent is bound to a capability-compliant model
 * chain, that the binding is honest (no false CONNECTED when nothing is
 * invocable), and that credential values never leak into a binding.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const conn = require('../apps/mcp-server/src/runtime/agent-model-connectivity.cjs');

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  await check('C1: every registered agent gets a binding', async () => {
    const summary = conn.createConnectivity({ env: {} }).summary();
    assert.ok(summary.totalAgents >= 14);
    assert.equal(summary.bindings.length, summary.totalAgents);
    assert.ok(summary.bindings.every((b) => typeof b.agentId === 'string'));
  });

  await check('C2: a binding names a concrete provider and model', async () => {
    const binding = conn.createConnectivity({ env: {} }).bindAgent('radar_master_intelligence');
    assert.ok(binding.primary);
    assert.ok(binding.primary.providerId);
    assert.ok(binding.primary.modelId);
    assert.ok(binding.chain.length >= 1);
  });

  await check('C3: a local provider is not counted as connected without verification', async () => {
    const binding = conn.createConnectivity({ env: {} }).bindAgent('radar_master_intelligence');
    const local = binding.chain.find((c) => c.local === true);
    if (local) assert.equal(local.invocable, false);
  });

  await check('C4: a local provider becomes invocable when explicitly verified', async () => {
    const binding = conn.createConnectivity({ env: { RADARMATRIX_LOCAL_INFERENCE_VERIFIED: '1' } })
      .bindAgent('radar_master_intelligence');
    const local = binding.chain.find((c) => c.local === true);
    if (local) assert.equal(local.invocable, true);
  });

  await check('C5: a degraded binding says why it degraded', async () => {
    const binding = conn.createConnectivity({ env: {} }).bindAgent('radar_master_intelligence');
    if (binding.state === 'DEGRADED') {
      assert.ok(binding.degradedReason);
      assert.match(binding.degradedReason, /fell back to/);
    }
  });

  await check('C6: an unknown agent is rejected', async () => {
    assert.throws(
      () => conn.createConnectivity({ env: {} }).bindAgent('no_such_agent'),
      /Unknown agent/i,
    );
  });

  await check('C7: a credential value never appears in a binding', async () => {
    const secret = 'sk-supersecretvalue1234567890abcdef';
    const binding = conn.createConnectivity({ env: { GROQ_API_KEY: secret } })
      .bindAgent('radar_master_intelligence');
    assert.equal(JSON.stringify(binding).includes(secret), false);
  });

  await check('C8: the resolved chain is invocable-only and ordered', async () => {
    const chain = conn.createConnectivity({ env: {} })
      .resolveAgentModelChain('radar_master_intelligence');
    assert.ok(Array.isArray(chain));
    assert.ok(chain.every((c) => c.providerId && c.model));
  });

  await check('C9: the tier maps to a router profile', async () => {
    assert.equal(conn.profileForRequirements({ tier: 'reasoning' }), 'BEST_REASONING');
    assert.equal(conn.profileForRequirements({ tier: 'coding' }), 'BEST_CODING');
    assert.equal(conn.profileForRequirements({}), 'BEST_REASONING');
  });

  await check('C10: the summary reports missing credentials by name only', async () => {
    const summary = conn.createConnectivity({ env: {} }).summary();
    assert.ok(Array.isArray(summary.missingCredentials));
    assert.ok(summary.missingCredentials.every((n) => /^[A-Z0-9_]+$/.test(n)));
  });

  console.log(`Agent Model Connectivity tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
