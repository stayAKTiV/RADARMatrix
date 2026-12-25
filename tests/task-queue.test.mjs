/**
 * Durable Task Queue, Scheduler & Worker Tests (RADAR_AGENT_LOOP, Phase 1)
 *
 * Covers the durable queue: persistence, leases and concurrent-claim
 * protection, checkpoints, controlled retry with backoff, dead-letter
 * handling, lease recovery after worker interruption, the approval gate, the
 * scheduler tick, and the worker end-to-end path through a real registered
 * specialist agent.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const scheduler = require('../apps/mcp-server/src/runtime/scheduler.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'task-queue-'));
  const filePath = join(dir, 'tasks.json');
  let current = new Date('2026-12-18T20:00:00.000Z').getTime();
  const clock = {
    now: () => new Date(current),
    advance: (ms) => { current += ms; },
    set: (iso) => { current = new Date(iso).getTime(); },
  };
  const queue = createTaskQueue({ filePath, now: clock.now, baseMs: 1000, maxMs: 60000, random: () => 1, leaseMs: 30000 });
  return { dir, filePath, clock, queue };
}

const researchTask = (overrides = {}) => ({
  kind: 'agent.plan',
  agentId: 'succubus_research_intelligence',
  input: { question: 'What are the current trends for African artists on Instagram?' },
  priority: 'P1',
  projectId: 'radarcharts',
  ...overrides,
});

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };
  const checkAsync = async (name, fn) => {
    try {
      await fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };

  // --- persistence -----------------------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    check('enqueue persists the task durably to disk', () => {
      assert.ok(existsSync(f.filePath));
      const onDisk = JSON.parse(readFileSync(f.filePath, 'utf8'));
      assert.equal(onDisk.tasks.length, 1);
      assert.equal(onDisk.tasks[0].id, task.id);
    });
    check('a fresh queue instance reads the persisted state (durability)', () => {
      const reloaded = createTaskQueue({ filePath: f.filePath, now: f.clock.now });
      assert.equal(reloaded.get(task.id).status, 'QUEUED');
    });
    check('summary reports status counts', () => {
      assert.deepEqual(f.queue.summary(), { total: 1, byStatus: { QUEUED: 1 } });
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- claiming and leases -----------------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    const claimed = f.queue.claimNext({ workerId: 'worker-1' });
    check('claim moves the task to RUNNING with a lease', () => {
      assert.equal(claimed.status, 'RUNNING');
      assert.equal(claimed.lease.workerId, 'worker-1');
      assert.equal(claimed.attempts, 1);
    });
    check('a second worker cannot claim the leased task', () => {
      assert.equal(f.queue.claimNext({ workerId: 'worker-2' }), null);
    });
    check('checkpoint records worker progress', () => {
      const checkpointed = f.queue.checkpoint(task.id, { workerId: 'worker-1', data: { step: 'skills_resolved' } });
      assert.equal(checkpointed.checkpoint.data.step, 'skills_resolved');
    });
    check('another worker cannot checkpoint or complete a leased task', () => {
      assert.throws(() => f.queue.checkpoint(task.id, { workerId: 'worker-2', data: {} }), (e) => e.code === 'LEASE_OWNER_MISMATCH');
      assert.throws(() => f.queue.complete(task.id, { workerId: 'worker-2' }), (e) => e.code === 'LEASE_OWNER_MISMATCH');
    });
    check('completion records result and verification', () => {
      const completed = f.queue.complete(task.id, {
        workerId: 'worker-1',
        result: { planId: 'plan_1' },
        verification: { passed: true, checks: [] },
      });
      assert.equal(completed.status, 'COMPLETED');
      assert.equal(completed.result.planId, 'plan_1');
      assert.equal(completed.verification.passed, true);
      assert.equal(completed.lease, null);
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- priority ordering ---------------------------------------------------------
  {
    const f = makeFixture();
    f.queue.enqueue(researchTask({ priority: 'P3' }));
    f.queue.enqueue(researchTask({ priority: 'P0' }));
    f.queue.enqueue(researchTask({ priority: 'P1' }));
    const claimed = f.queue.claimNext({ workerId: 'worker-1' });
    check('claim selects the highest-priority due task (P0 first)', () => {
      assert.equal(claimed.priority, 'P0');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- retry, backoff and dead-letter ---------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask({ maxAttempts: 2 }));
    f.queue.claimNext({ workerId: 'worker-1' });
    const failed = f.queue.fail(task.id, { workerId: 'worker-1', error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    check('transient failure schedules a retry with backoff', () => {
      assert.equal(failed.status, 'RETRYABLE');
      assert.equal(failed.lastError.class, 'TRANSIENT');
      assert.ok(failed.nextRetryAt, 'nextRetryAt must be set');
      assert.ok(new Date(failed.nextRetryAt) > f.clock.now(), 'retry must be in the future');
    });
    check('retry is not due before nextRetryAt', () => {
      assert.equal(f.queue.claimNext({ workerId: 'worker-1' }), null);
    });
    f.clock.advance(2000);
    const reclaimed = f.queue.claimNext({ workerId: 'worker-1' });
    check('due retry is claimed again with attempt count increased', () => {
      assert.equal(reclaimed.status, 'RUNNING');
      assert.equal(reclaimed.attempts, 2);
    });
    const failedAgain = f.queue.fail(task.id, { workerId: 'worker-1', error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    check('exhausted retries move to the dead-letter queue', () => {
      assert.equal(failedAgain.status, 'DEAD_LETTER');
      assert.equal(f.queue.deadLetters().length, 1);
      assert.equal(f.queue.deadLetters()[0].id, task.id);
    });
    rmSync(f.dir, { recursive: true, force: true });
  }
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    f.queue.claimNext({ workerId: 'worker-1' });
    const failed = f.queue.fail(task.id, { workerId: 'worker-1', error: new Error('403 forbidden permission denied') });
    check('permanent failures are never retried and go straight to dead-letter', () => {
      assert.equal(failed.status, 'DEAD_LETTER');
      assert.equal(failed.lastError.class, 'PERMISSION');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- lease recovery after worker interruption -------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    f.queue.claimNext({ workerId: 'worker-1' });
    f.queue.checkpoint(task.id, { workerId: 'worker-1', data: { step: 'planned' } });
    f.clock.advance(31000); // lease (30s) expires; worker interrupted
    const recovered = f.queue.recoverExpiredLeases();
    check('expired lease is recovered for re-claim with checkpoint intact', () => {
      assert.deepEqual(recovered, [task.id]);
      const taskAfter = f.queue.get(task.id);
      assert.equal(taskAfter.status, 'RETRYABLE');
      assert.equal(taskAfter.checkpoint.data.step, 'planned', 'checkpoint must survive recovery');
    });
    const reclaimed = f.queue.claimNext({ workerId: 'worker-2' });
    check('a different worker can resume the recovered task', () => {
      assert.equal(reclaimed.status, 'RUNNING');
      assert.equal(reclaimed.lease.workerId, 'worker-2');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- cancel / suspend / resume ----------------------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    f.queue.suspend(task.id);
    check('suspended tasks leave the due set', () => {
      assert.equal(f.queue.get(task.id).status, 'SUSPENDED');
      assert.equal(f.queue.claimNext({ workerId: 'worker-1' }), null);
    });
    f.queue.resume(task.id);
    check('resume returns the task to QUEUED', () => {
      assert.equal(f.queue.get(task.id).status, 'QUEUED');
    });
    f.queue.cancel(task.id, { reason: 'owner request' });
    check('terminal tasks cannot be cancelled again', () => {
      assert.equal(f.queue.get(task.id).status, 'CANCELLED');
      assert.throws(() => f.queue.cancel(task.id), (e) => e.code === 'TERMINAL_TASK');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- approval gate ------------------------------------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask({ requiresApproval: true }));
    f.queue.claimNext({ workerId: 'worker-1' });
    const waiting = f.queue.requestApproval(task.id, { result: { planId: 'plan_high_impact' }, verification: { passed: true } });
    check('high-impact result waits at the approval gate', () => {
      assert.equal(waiting.status, 'APPROVAL_WAITING');
      assert.equal(waiting.result.planId, 'plan_high_impact', 'result must be recorded for the approver');
    });
    check('approval requires an approver identity', () => {
      assert.throws(() => f.queue.resolveApproval(task.id, { decision: 'APPROVE' }), (e) => e.code === 'APPROVER_REQUIRED');
    });
    const approved = f.queue.resolveApproval(task.id, { decision: 'APPROVE', approverId: 'founder' });
    check('APPROVE finalises the recorded result as COMPLETED', () => {
      assert.equal(approved.status, 'COMPLETED');
      assert.equal(approved.approval.decision, 'APPROVE');
      assert.equal(approved.approval.approverId, 'founder');
      assert.equal(approved.result.planId, 'plan_high_impact');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask({ requiresApproval: true }));
    f.queue.claimNext({ workerId: 'worker-1' });
    f.queue.requestApproval(task.id, { result: { planId: 'plan_x' } });
    const rejected = f.queue.resolveApproval(task.id, { decision: 'REJECT', approverId: 'founder', reason: 'out of scope' });
    check('REJECT cancels the task with the reason recorded', () => {
      assert.equal(rejected.status, 'CANCELLED');
      assert.equal(rejected.approval.reason, 'out of scope');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- scheduler ------------------------------------------------------------------------------
  {
    const f = makeFixture();
    f.queue.enqueue(researchTask({ priority: 'P2' }));
    f.queue.enqueue(researchTask({ priority: 'P0' }));
    const tick = scheduler.tick(f.queue);
    check('scheduler tick lists due tasks in priority order', () => {
      assert.equal(tick.dueTasks.length, 2);
      assert.equal(tick.dueTasks[0].priority, 'P0');
      assert.equal(tick.dueTasks[1].priority, 'P2');
    });
    check('scheduler tick does not claim tasks (execution belongs to the worker)', () => {
      assert.equal(f.queue.summary().byStatus.QUEUED, 2);
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- worker end-to-end through a real registered specialist agent ------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask());
    const worker = createWorker({ queue: f.queue, workerId: 'worker-1', now: f.clock.now });
    await checkAsync('worker executes a specialist-agent task end-to-end', async () => {
      const result = await worker.runOnce();
      assert.equal(result.ran, true);
      assert.equal(result.outcome, 'completed');
      assert.equal(result.status, 'COMPLETED');
      assert.equal(result.modelInvoked, false, 'deterministic plan path must honestly report no model invocation');
      assert.equal(result.verification.passed, true);
      const done = f.queue.get(task.id);
      assert.ok(done.result.planId, 'a real agent plan must be produced');
      assert.equal(done.result.agentId, 'succubus_research_intelligence');
    });
    await checkAsync('worker reports idle when no task is due', async () => {
      const result = await worker.runOnce();
      assert.equal(result.ran, false);
      assert.equal(result.reason, 'no_due_task');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  // --- worker failure paths ----------------------------------------------------------------------
  {
    const f = makeFixture();
    const task = f.queue.enqueue(researchTask({ agentId: 'no_such_agent' }));
    const worker = createWorker({ queue: f.queue, workerId: 'worker-1', now: f.clock.now });
    await checkAsync('unknown agent fails closed to dead-letter (permanent, never retried)', async () => {
      const result = await worker.runOnce();
      assert.equal(result.outcome, 'failed');
      assert.equal(result.status, 'DEAD_LETTER');
      assert.equal(result.errorClass, 'PERMANENT');
      assert.equal(f.queue.get(task.id).status, 'DEAD_LETTER');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }
  {
    const f = makeFixture();
    f.queue.enqueue({ kind: 'unregistered.kind', input: {} });
    const worker = createWorker({ queue: f.queue, workerId: 'worker-1', now: f.clock.now });
    await checkAsync('task kind without an executor fails without crashing the worker', async () => {
      const result = await worker.runOnce();
      assert.equal(result.outcome, 'failed');
      assert.equal(result.errorClass, 'PERMANENT');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }
  {
    const f = makeFixture();
    f.queue.enqueue(researchTask({ requiresApproval: true }));
    const worker = createWorker({ queue: f.queue, workerId: 'worker-1', now: f.clock.now });
    await checkAsync('high-impact task waits for approval instead of self-approving', async () => {
      const result = await worker.runOnce();
      assert.equal(result.outcome, 'awaiting_approval');
      assert.equal(result.status, 'APPROVAL_WAITING');
      assert.ok(result.result && result.result.planId, 'result must be recorded for the approver');
    });
    rmSync(f.dir, { recursive: true, force: true });
  }
  {
    const f = makeFixture();
    f.queue.enqueue(researchTask());
    const worker = createWorker({ queue: f.queue, workerId: 'worker-1', now: f.clock.now });
    await checkAsync('runUntilIdle drains due tasks and stops when idle', async () => {
      const result = await worker.runUntilIdle();
      assert.equal(result.idle, true);
      assert.equal(result.cycles, 1);
      assert.equal(f.queue.summary().byStatus.COMPLETED, 1);
    });
    rmSync(f.dir, { recursive: true, force: true });
  }

  console.log(`Task queue, scheduler & worker tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
