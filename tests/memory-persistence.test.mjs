/**
 * RADARMatrix Memory Persistence Tests
 *
 * Verifies the real knowledge lifecycle through the BrandGateway and the
 * JSON WorkspaceStore:
 *   - a successful write is verifiably stored (survives a fresh store instance)
 *   - a successful search returns actual matching records
 *   - a memory result retains source, workspace, timestamp and provenance
 *   - workspace isolation holds (a memory written in w_dev is not visible elsewhere)
 *   - a write without approval is refused (APPROVAL_REQUIRED)
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceStore } from '../apps/mcp-server/src/runtime/workspace-store.mjs';
import { BrandGateway } from '../apps/mcp-server/src/runtime/brand-gateway.mjs';

const W = 'w_dev';

function ctx(callerId = 'admin_123') {
  return { caller_id: callerId, workspace_id: W, request_id: `req_${Math.random().toString(36).slice(2)}` };
}

export async function runAllTests() {
  const dir = await mkdtemp(join(tmpdir(), 'radarmatrix-memory-'));
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`  ✗ ${name}: ${error.message}`);
    }
  };

  try {
    const file = join(dir, 'workspace.json');
    const store = new WorkspaceStore(file);
    await store.init();
    const gateway = new BrandGateway(store);

    // 1. Write requires approval.
    const denied = await gateway.invoke({
      tool: 'radar.remember',
      params: { workspace_id: W, text: 'unapproved memory' },
      context: ctx(),
    });
    check('write without approval is refused', () => {
      assert.equal(denied.success, false);
      assert.equal(denied.error.code, 'APPROVAL_REQUIRED');
    });

    // 2. Approved write returns a real persisted id.
    const written = await gateway.invoke({
      tool: 'radar.remember',
      params: { workspace_id: W, text: 'RADARCharts release radar launch plan', kind: 'decision', tags: ['release'] },
      context: ctx(),
      approval: { approved: true },
    });
    check('approved write returns a persisted memory id', () => {
      assert.equal(written.success, true);
      assert.match(written.data.memory_id, /^memory_/);
      assert.equal(written.data.memory.text, 'RADARCharts release radar launch plan');
    });

    // 3. Search returns the actual record with provenance.
    const found = await gateway.invoke({
      tool: 'radar.search',
      params: { workspace_id: W, query: 'release radar' },
      context: ctx(),
    });
    check('search returns the stored record with provenance', () => {
      assert.equal(found.success, true);
      assert.equal(found.data.total, 1);
      const record = found.data.results[0];
      assert.equal(record.id, written.data.memory_id);
      assert.equal(record.workspace_id, W);
      assert.equal(record.source, 'operator');
      assert.ok(record.created_at);
      assert.equal(record.provenance.origin, 'radar.remember');
      assert.equal(record.provenance.recorded_by, 'admin_123');
    });

    // 4. A non-matching query returns zero, not a fabricated hit.
    const miss = await gateway.invoke({
      tool: 'radar.search',
      params: { workspace_id: W, query: 'zzz-no-such-term' },
      context: ctx(),
    });
    check('non-matching search returns zero results', () => {
      assert.equal(miss.success, true);
      assert.equal(miss.data.total, 0);
    });

    // 5. Persistence survives a fresh store instance (real disk write).
    const reopened = new WorkspaceStore(file);
    await reopened.init();
    const afterReload = reopened.searchMemories(W, 'release radar');
    check('memory survives a fresh store instance', () => {
      assert.equal(afterReload.length, 1);
      assert.equal(afterReload[0].id, written.data.memory_id);
    });

    // 6. Workspace isolation: another workspace cannot read w_dev memory.
    const other = await gateway.invoke({
      tool: 'radar.search',
      params: { workspace_id: 'w_other', query: 'release radar' },
      context: { caller_id: 'admin_123', workspace_id: 'w_other', request_id: 'req_other' },
    });
    check('workspace isolation blocks cross-workspace reads', () => {
      assert.equal(other.success, false);
    });

    // 7. Decision records persist too.
    const decision = await gateway.invoke({
      tool: 'radar.record_decision',
      params: { workspace_id: W, action: 'approve_release', reason: 'Owner approved the release plan' },
      context: ctx(),
      approval: { approved: true },
    });
    const fresh = new WorkspaceStore(file);
    await fresh.init();
    const decisions = fresh.listDecisions(W);
    check('decision record is persisted with provenance', () => {
      assert.equal(decision.success, true);
      assert.match(decision.data.decision_id, /^decision_/);
      assert.ok(decisions.some((d) => d.id === decision.data.decision_id));
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  console.log(`\nMemory persistence tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
