/**
 * RADARMatrix Project Catalogue Tests
 *
 * Verifies that the organisational project graph is explicit, provenance-aware
 * and honest about repository and delivery verification. Registration never
 * grants runtime access or promotes implementation state.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const registry = JSON.parse(readFileSync(resolve(ROOT, 'apps/agent-skills/registry.json'), 'utf8'));
const projects = registry.projects || [];
const byId = new Map(projects.map((p) => [p.id, p]));

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  check('project catalogue version and evidence policy are declared', () => {
    assert.equal(registry.projectCatalogueVersion, '1.0.0');
    assert.equal(registry.projectCataloguePolicy.requireEvidenceForVerified, true);
    assert.ok(registry.projectCataloguePolicy.deliveryStates.includes('PLANNED'));
  });

  check('project identifiers are unique and kebab-case', () => {
    assert.equal(byId.size, projects.length, 'duplicate project identifiers');
    for (const p of projects) assert.match(p.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  check('REM ecosystem projects are registered', () => {
    for (const id of ['radarsite', 'radarmatrix', 'radarme', 'dumb', 'radar-sonic-engine', 'halo-os', 'radar-everywhere', 'radarkit', 'radarmusic', 'motherland-rdr']) {
      assert.ok(byId.has(id), `missing project ${id}`);
    }
  });

  check('every project has identity, owner context, delivery state and provenance', () => {
    for (const p of projects) {
      for (const field of ['id', 'name', 'classification', 'domain', 'parentOrganisation', 'parentBrand', 'description', 'status', 'deliveryState', 'provenance']) {
        assert.ok(p[field], `${p.id}: missing ${field}`);
      }
      assert.equal(p.parentOrganisation, 'ROYAL_EMPIRE_MANAGEMENT', `${p.id}: unexpected parent organisation`);
      assert.equal(p.parentBrand, 'RADARCHARTS_BY_REM', `${p.id}: unexpected parent brand`);
    }
  });

  check('every repository binding carries an explicit verification state', () => {
    for (const p of projects) {
      for (const repo of p.relatedRepositories || []) {
        assert.ok(repo.repository && repo.role, `${p.id}: repository binding missing identity/role`);
        assert.ok(['VERIFIED', 'USER_REPORTED_UNVERIFIED', 'DISCOVERED_UNVERIFIED'].includes(repo.verificationState), `${p.id}: invalid repository verification state`);
        if (repo.verificationState === 'VERIFIED') {
          assert.ok(repo.verifiedRef || repo.verifiedCommit, `${p.id}: verified repository needs a verified ref or commit`);
        }
      }
    }
  });

  check('RADARMatrix repository is the only project binding verified by this catalogue commit', () => {
    const matrix = byId.get('radarmatrix');
    assert.ok(matrix.relatedRepositories.some((r) => r.repository === 'stayAKTiV/RADARMatrix' && r.verificationState === 'VERIFIED'));
    for (const p of projects.filter((x) => x.id !== 'radarmatrix')) {
      for (const r of p.relatedRepositories || []) {
        if (r.repository !== 'stayAKTiV/RADARMatrix') assert.notEqual(r.verificationState, 'VERIFIED', `${p.id}: unverified repository promoted`);
      }
    }
  });

  check('registration does not imply implementation, deployment or runtime access', () => {
    for (const p of projects) {
      assert.equal(p.status, 'REGISTERED');
      assert.ok(['PLANNED', 'DOCUMENTATION_ONLY', 'PARTIAL_REPORTED', 'IMPLEMENTED_UNVERIFIED', 'TESTED', 'DEPLOYED', 'VERIFIED'].includes(p.deliveryState));
    }
  });

  check('RADAR Sonic Engine canonical record is retained without duplication', () => {
    assert.equal(projects.filter((p) => p.id === 'radar-sonic-engine').length, 1);
    assert.equal(byId.get('radar-sonic-engine').deliveryState, 'DOCUMENTATION_ONLY');
  });

  return { passed, failed };
}
