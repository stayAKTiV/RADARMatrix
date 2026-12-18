/**
 * Control Centre — Execution Architecture View Tests (directive: Phase H)
 *
 * The view must reflect ACTUAL runtime state: provider lifecycle, integration
 * gateway summary, project binding summary and model receipts. Missing inputs
 * are reported as unavailable, never as healthy.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const modelProvider = require('../apps/mcp-server/src/runtime/model-provider.cjs');
const { createIntegrationGateway } = require('../apps/mcp-server/src/runtime/integration-gateway.cjs');
const { createProjectBinding } = require('../apps/mcp-server/src/runtime/project-binding.cjs');

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  check('V1: missing inputs are reported unavailable, never healthy', () => {
    const view = controlCentre.executionArchitectureView({});
    assert.equal(view.providers.available, false);
    assert.equal(view.integrations.available, false);
    assert.equal(view.projects.available, false);
    assert.equal(view.modelReceipts.available, false);
  });

  check('V2: view reflects real provider lifecycle, gateway and project summaries', () => {
    const lifecycle = modelProvider.providerLifecycle({ env: {} });
    const gw = createIntegrationGateway({});
    const pb = createProjectBinding({ initialProjects: [] });
    const view = controlCentre.executionArchitectureView({
      providerLifecycle: lifecycle,
      integrationGateway: gw,
      projectBinding: pb,
      receipts: [{ invoked: true, at: '2026-01-01T00:00:00Z' }, { invoked: false, at: '2026-01-01T00:01:00Z' }],
    });
    assert.equal(view.providers.available, true);
    assert.equal(view.providers.providers.length, lifecycle.providers.length);
    assert.equal(view.integrations.summary.totalIntegrations, gw.summary().totalIntegrations);
    assert.equal(view.projects.summary.totalProjects, 0);
    assert.equal(view.modelReceipts.total, 2);
    assert.equal(view.modelReceipts.invoked, 1);
    assert.equal(view.modelReceipts.failed, 1);
  });

  console.log(`Execution architecture view tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}
