/**
 * Canonical Task Envelope Tests (Phase 2)
 *
 * Covers the single task record every interface references:
 *  - envelope normalization (workspace, actor, context refs, specialist,
 *    model, tool allowlist, approval state, idempotency key)
 *  - credential material is refused in envelope fields
 *  - approval state defaults fail-closed (PENDING when approval required)
 *  - runtime status maps honestly to the M4 contract TaskState vocabulary
 *    (no agent-claimed COMPLETED: unverified stays COMPLETED_UNVERIFIED)
 *  - file-backed queue dedupes on (workspaceId, idempotencyKey)
 *  - D1 queue dedupes on the same scope (migration 0008 columns)
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const loop = require('../apps/mcp-server/src/runtime/agent-loop.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');

const NOW = () => '2027-01-01T00:00:00.000Z';

function makeQueue() {
  const dir = mkdtempSync(join(tmpdir(), 'canonical-envelope-'));
  const filePath = join(dir, 'tasks.json');
  const queue = createTaskQueue({ filePath, now: () => new Date(NOW()), random: () => 1 });
  return { dir, filePath, queue };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };

  // --- normalization ---------------------------------------------------------
  check('createTask attaches a normalized envelope from top-level fields', () => {
    const task = loop.createTask({
      kind: 'agent.plan',
      agentId: 'research-agent',
      workspaceId: ' ws-founder ',
      actorId: 'founder',
      contextRefs: ['repo:stayAKTiV/RADARMatrix', 'memory:project-guide'],
      modelId: 'gpt-test',
      permissions: ['github.read'],
      idempotencyKey: 'req-001',
    }, { now: NOW, id: 't-env-1' });
    assert.equal(task.envelope.workspaceId, 'ws-founder');
    assert.equal(task.envelope.actor, 'founder');
    assert.deepEqual(task.envelope.contextRefs, ['repo:stayAKTiV/RADARMatrix', 'memory:project-guide']);
    assert.equal(task.envelope.specialistId, 'research-agent');
    assert.equal(task.envelope.model.modelId, 'gpt-test');
    assert.deepEqual(task.envelope.permissions, ['github.read']);
    assert.equal(task.envelope.idempotencyKey, 'req-001');
    assert.equal(task.envelope.approvalState, 'NOT_REQUIRED');
    assert.equal(task.contractState, 'READY');
  });

  check('nested envelope object wins over top-level fields', () => {
    const task = loop.createTask({
      kind: 'agent.plan',
      workspaceId: 'outer',
      envelope: { workspaceId: 'inner', model: { providerId: 'p1', modelId: 'm1' } },
    }, { now: NOW, id: 't-env-2' });
    assert.equal(task.envelope.workspaceId, 'inner');
    assert.equal(task.envelope.model.providerId, 'p1');
    assert.equal(task.envelope.model.modelId, 'm1');
  });

  check('tasks without envelope input still get a complete envelope shape', () => {
    const task = loop.createTask({ kind: 'agent.plan' }, { now: NOW, id: 't-env-3' });
    assert.equal(task.envelope.workspaceId, null);
    assert.equal(task.envelope.actor, null);
    assert.deepEqual(task.envelope.contextRefs, []);
    assert.deepEqual(task.envelope.permissions, []);
    assert.equal(task.envelope.idempotencyKey, null);
    assert.equal(task.envelope.approvalState, 'NOT_REQUIRED');
  });

  // --- fail-closed rules -------------------------------------------------------
  check('approval-required tasks start PENDING, never NOT_REQUIRED', () => {
    const task = loop.createTask({ kind: 'agent.execute', requiresApproval: true }, { now: NOW, id: 't-env-4' });
    assert.equal(task.envelope.approvalState, 'PENDING');
    assert.equal(task.contractState, 'AWAITING_APPROVAL');
  });

  check('credential-shaped envelope values are refused', () => {
    assert.throws(
      () => loop.createTask({ kind: 'x', permissions: ['Bearer abc123'] }, { now: NOW }),
      (e) => e.code === 'INVALID_ENVELOPE',
    );
    assert.throws(
      () => loop.createTask({ kind: 'x', workspaceId: 'api_key=xyz' }, { now: NOW }),
      (e) => e.code === 'INVALID_ENVELOPE',
    );
  });

  check('unknown approval states and non-string fields are refused', () => {
    assert.throws(
      () => loop.createTask({ kind: 'x', envelope: { approvalState: 'MAYBE' } }, { now: NOW }),
      (e) => e.code === 'INVALID_ENVELOPE',
    );
    assert.throws(
      () => loop.createTask({ kind: 'x', workspaceId: 42 }, { now: NOW }),
      (e) => e.code === 'INVALID_ENVELOPE',
    );
    assert.throws(
      () => loop.createTask({ kind: 'x', permissions: 'github.read' }, { now: NOW }),
      (e) => e.code === 'INVALID_ENVELOPE',
    );
  });

  // --- contract state mapping (M4 domain law 1) --------------------------------
  check('COMPLETED without verification verdict maps to COMPLETED_UNVERIFIED', () => {
    assert.equal(loop.toContractTaskState({ status: 'COMPLETED' }), 'COMPLETED_UNVERIFIED');
    assert.equal(loop.toContractTaskState({ status: 'COMPLETED', verification: { verdict: 'VERIFIED' } }), 'COMPLETED_VERIFIED');
    assert.equal(loop.toContractTaskState({ status: 'COMPLETED', verification: { verdict: 'VERIFICATION_FAILED' } }), 'VERIFICATION_FAILED');
    assert.equal(loop.toContractTaskState({ status: 'RUNNING' }), 'EXECUTING');
    assert.equal(loop.toContractTaskState({ status: 'SUSPENDED' }), 'BLOCKED');
    assert.equal(loop.toContractTaskState({ status: 'DEAD_LETTER' }), 'FAILED');
  });

  // --- file queue idempotency ----------------------------------------------------
  {
    const f = makeQueue();
    const input = {
      kind: 'agent.plan',
      agentId: 'research-agent',
      workspaceId: 'ws-founder',
      idempotencyKey: 'req-001',
      input: { request: 'audit the repo' },
    };
    const first = f.queue.enqueue(input);
    check('first enqueue persists one task with envelope', () => {
      assert.equal(first.envelope.idempotencyKey, 'req-001');
      assert.equal(first.idempotentReplay, undefined);
      const onDisk = JSON.parse(readFileSync(f.filePath, 'utf8'));
      assert.equal(onDisk.tasks.length, 1);
      assert.equal(onDisk.tasks[0].envelope.workspaceId, 'ws-founder');
    });
    const second = f.queue.enqueue({ ...input, input: { request: 'audit the repo again' } });
    check('duplicate (workspaceId, idempotencyKey) replays the existing task', () => {
      assert.equal(second.id, first.id);
      assert.equal(second.idempotentReplay, true);
      const onDisk = JSON.parse(readFileSync(f.filePath, 'utf8'));
      assert.equal(onDisk.tasks.length, 1);
    });
    const otherWorkspace = f.queue.enqueue({ ...input, workspaceId: 'ws-other' });
    check('same key in another workspace is a distinct task', () => {
      assert.notEqual(otherWorkspace.id, first.id);
      assert.equal(otherWorkspace.idempotentReplay, undefined);
    });
    const noKey = f.queue.enqueue({ kind: 'agent.plan', workspaceId: 'ws-founder' });
    const noKey2 = f.queue.enqueue({ kind: 'agent.plan', workspaceId: 'ws-founder' });
    check('tasks without an idempotency key are never deduped', () => {
      assert.notEqual(noKey.id, noKey2.id);
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- D1 queue idempotency (real SQLite via node:sqlite D1 shim) ---------------
  // Mirrors tests/webhook-d1.test.mjs: applies the real migrations (0002 +
  // 0008) to an in-memory SQLite database behind a D1Binding shim. This
  // verifies the adapter contract and SQL; it does NOT verify Cloudflare D1.
  await checkAsync('D1 enqueue dedupes on (workspace_id, idempotency_key) and round-trips the envelope', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
    const mig0002 = readFileSync(new URL('../apps/mcp-server/migrations/0002_event_gateway.sql', import.meta.url), 'utf8');
    const mig0008 = readFileSync(new URL('../apps/mcp-server/migrations/0008_canonical_task_envelope.sql', import.meta.url), 'utf8');
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(mig0002);
    db.exec(mig0008);
    const shim = {
      prepare(sql) {
        let values = [];
        const statement = {
          bind(...v) { values = v; return statement; },
          async run() { const r = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
          async all() { return { results: db.prepare(sql).all(...values), success: true }; },
          async first(column) { const row = db.prepare(sql).get(...values); return !row ? null : (column ? row[column] : row); },
        };
        return statement;
      },
      async batch() { throw new Error('batch not implemented in shim'); },
      async exec(sql) { db.exec(sql); },
    };
    const d1Queue = createD1TaskQueue(shim, { now: () => new Date(NOW()), random: () => 1 });
    const input = {
      kind: 'agent.plan',
      agentId: 'research-agent',
      workspaceId: 'ws-founder',
      actorId: 'founder',
      idempotencyKey: 'd1-req-001',
      permissions: ['github.read'],
      input: { request: 'audit' },
    };
    const first = await d1Queue.enqueue(input);
    assert.equal(first.envelope.idempotencyKey, 'd1-req-001');
    assert.equal(first.idempotentReplay, undefined);
    const second = await d1Queue.enqueue({ ...input, input: { request: 'audit again' } });
    assert.equal(second.id, first.id);
    assert.equal(second.idempotentReplay, true);
    const rows = db.prepare('SELECT COUNT(*) AS n FROM agent_tasks').get();
    assert.equal(Number(rows.n), 1);
    const fetched = await d1Queue.get(first.id);
    assert.equal(fetched.envelope.workspaceId, 'ws-founder');
    assert.equal(fetched.envelope.actor, 'founder');
    assert.deepEqual(fetched.envelope.permissions, ['github.read']);
    assert.equal(fetched.contractState, 'READY');
    db.close();
  });

  console.log(`  canonical-task-envelope: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}
