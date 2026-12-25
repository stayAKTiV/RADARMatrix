/**
 * Governance Persistence Tests (directive: Phase D)
 *
 * Verifies that Integration Gateway state/assignments/audit and Project
 * Binding records/validation reports/audit are persisted to D1 (shimmed over
 * node:sqlite) and survive a fresh runtime instance (hydrate), instead of
 * living only in in-memory Maps.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { createIntegrationGateway } = require('../apps/mcp-server/src/runtime/integration-gateway.cjs');
const { createProjectBinding } = require('../apps/mcp-server/src/runtime/project-binding.cjs');
const { createD1GovernanceStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-governance.ts');

const MIGRATION = readFileSync(new URL('../apps/mcp-server/migrations/0005_governance.sql', import.meta.url), 'utf8');

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(MIGRATION);
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() { const r = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) { const row = db.prepare(sql).get(...values); if (!row) return null; return column ? row[column] : row; },
    };
    return statement;
  }
  return { db, prepare };
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };
  const checkAsync = async (name, fn) => { try { await fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  await checkAsync('G1: integration state transitions persist to D1 and hydrate in a new instance', async () => {
    const d1 = createSqliteD1();
    const store = createD1GovernanceStore(d1);
    const gw1 = createIntegrationGateway({ store });
    await gw1.transition('github_readonly', 'AUTHENTICATED');
    const gw2 = createIntegrationGateway({ store });
    const hydrated = await gw2.hydrate();
    assert.equal(hydrated.hydrated, true);
    assert.equal(gw2.getRecord('github_readonly').lifecycleState, 'AUTHENTICATED');
  });

  await checkAsync('G2: integration assignments persist and survive revocation', async () => {
    const d1 = createSqliteD1();
    const store = createD1GovernanceStore(d1);
    const gw1 = createIntegrationGateway({ store });
    await gw1.assign('github_readonly', { type: 'project', targetId: 'radarcharts' }, { scopes: ['read'], grantedBy: 'founder' });
    const gw2 = createIntegrationGateway({ store });
    await gw2.hydrate();
    const assignments = gw2.listAssignments({ integrationId: 'github_readonly' });
    assert.equal(assignments.length, 1);
    assert.equal(assignments[0].targetId, 'radarcharts');
    await gw2.unassign('github_readonly', { type: 'project', targetId: 'radarcharts' }, { revokedBy: 'founder' });
    const gw3 = createIntegrationGateway({ store });
    await gw3.hydrate();
    assert.equal(gw3.listAssignments({ integrationId: 'github_readonly' }).length, 0);
  });

  await checkAsync('G3: integration audit is persisted to D1', async () => {
    const d1 = createSqliteD1();
    const store = createD1GovernanceStore(d1);
    const gw = createIntegrationGateway({ store });
    await gw.transition('github_readonly', 'AUTHENTICATED');
    await new Promise((r) => setTimeout(r, 20));
    const rows = await store.integrations.listAudit('github_readonly');
    assert.ok(rows.length >= 1);
    assert.equal(rows[0].event, 'state_transition');
  });

  await checkAsync('G4: project binding records persist and hydrate', async () => {
    const d1 = createSqliteD1();
    const store = createD1GovernanceStore(d1);
    const project = {
      id: 'radarcharts', name: 'RADARCharts', description: 'd', businessOwner: 'founder', domain: 'media',
      repositoryRefs: [{ url: 'https://github.com/stayAKTiV/RADARMatrix' }], environments: [{ name: 'staging' }],
      infrastructureProviders: ['cloudflare'], requiredSkills: [], requiredAgents: [], permittedIntegrations: [],
      modelRequirements: {}, knowledgeSources: [], securityProfile: {}, deploymentPolicy: {}, testRequirements: [], status: 'PROPOSED',
    };
    const pb1 = createProjectBinding({ store, initialProjects: [] });
    await pb1.register(project);
    const pb2 = createProjectBinding({ store, initialProjects: [] });
    const hydrated = await pb2.hydrate();
    assert.equal(hydrated.projects, 1);
    assert.equal(pb2.getProject('radarcharts').name, 'RADARCharts');
  });

  await checkAsync('G5: project validation rejects unknown integrations and reports real grant state', async () => {
    const d1 = createSqliteD1();
    const store = createD1GovernanceStore(d1);
    const gw = createIntegrationGateway({ store });
    const project = {
      id: 'radarcharts', name: 'RADARCharts', description: 'd', businessOwner: 'founder', domain: 'media',
      repositoryRefs: [], environments: [], infrastructureProviders: [], requiredSkills: [], requiredAgents: [],
      permittedIntegrations: ['github_readonly', 'does_not_exist'], modelRequirements: {}, knowledgeSources: [],
      securityProfile: {}, deploymentPolicy: {}, testRequirements: [], status: 'PROPOSED',
    };
    const pb = createProjectBinding({ store, initialProjects: [], integrationGateway: gw });
    await pb.register(project);
    await pb.transition('radarcharts', 'VALIDATING');
    const report = await pb.validate('radarcharts');
    assert.equal(report.valid, false);
    assert.ok(report.errors.some((e) => e.includes('does_not_exist')));
    const check = report.checks.permittedIntegrations.checks.find((c) => c.integrationId === 'github_readonly');
    assert.equal(check.found, true);
    assert.equal(check.granted, false, 'ungranted integration must be reported as not granted');
  });

  console.log(`Governance persistence tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}
