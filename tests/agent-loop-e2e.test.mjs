/**
 * Agent Loop End-to-End Tests (RADARMatrix 2, Phase 3)
 *
 * Demonstrates the first autonomous operating loop, step by step, against
 * the directive's acceptance scenario:
 *   1. A task enters the system.
 *   2. RADARMatrix identifies the project.
 *   3. The correct agent is selected (skills and routing, never name matching).
 *   4. The agent retrieves its skill and knowledge.
 *   5. The agent executes the task.
 *   6. The result is verified.
 *   7. The result is saved.
 *   8. The task status updates.
 *   9. The system schedules or identifies the next task.
 *   10. The agent can resume after a worker interruption.
 * Plus the approval gate end-to-end, honest rejection of unroutable work,
 * and scheduled execution through the standalone worker entry script with
 * no admin portal open.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const engine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const scheduler = require('../apps/mcp-server/src/runtime/scheduler.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');

// Routes deterministically to market_analyst → succubus_research_intelligence.
const RESEARCH_TEXT = 'Research company market size and competitor analysis for a music brand';

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'loop-e2e-'));
  const filePath = join(dir, 'tasks.json');
  let current = new Date('2026-12-18T20:00:00.000Z').getTime();
  const clock = {
    now: () => new Date(current),
    advance: (ms) => { current += ms; },
  };
  const queue = createTaskQueue({ filePath, now: clock.now, baseMs: 1000, random: () => 1, leaseMs: 30000 });
  const worker = createWorker({ queue, workerId: 'worker-A', now: clock.now });
  return { dir, filePath, clock, queue, worker };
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

  const f = makeFixture();

  // Steps 1-3: task enters, project identified, correct agent selected.
  let submitted;
  await checkAsync('STEP 1-3: task enters the system with project and agent resolved', async () => {
    submitted = engine.submitTask(f.queue, { text: RESEARCH_TEXT, input: { question: RESEARCH_TEXT }, priority: 'P1' });
    assert.equal(submitted.task.status, 'QUEUED');
    assert.equal(submitted.task.cycleStage, 'ASSIGN', 'understanding/planning/assignment completed before enqueue');
    assert.equal(submitted.resolution.projectId, null, 'no project keyword matched — honestly unidentified');
    assert.equal(submitted.resolution.projectReason, 'unidentified');
    assert.equal(submitted.resolution.agentId, 'succubus_research_intelligence');
    assert.equal(submitted.resolution.routingAgentId, 'market_analyst');
    assert.ok(submitted.resolution.skillIds.includes('market-intelligence'));
  });

  check('STEP 2: project is identified from a registered project keyword', () => {
    const projects = eco.loadSkillRegistry().projects || [];
    const project = engine.identifyProject({ text: 'Design an ambient soundscape for the RADAR Sonic Engine', projects });
    assert.equal(project.projectId, 'radar-sonic-engine');
    assert.notEqual(project.reason, 'unidentified');
  });
  check('STEP 2: explicit project id is honoured and unknown ids are rejected', () => {
    const resolution = engine.resolveTask({ text: RESEARCH_TEXT, projectId: 'radar-sonic-engine' });
    assert.equal(resolution.projectId, 'radar-sonic-engine');
    assert.throws(() => engine.resolveTask({ text: RESEARCH_TEXT, projectId: 'no-such-project' }), (e) => e.code === 'UNKNOWN_PROJECT');
  });
  check('STEP 3: unroutable work is rejected, never assigned by name resemblance', () => {
    assert.throws(
      () => engine.submitTask(f.queue, { text: 'xyzzy qqqq vvvv' }),
      (e) => e.code === 'NO_AGENT_ASSIGNED',
    );
    assert.equal(f.queue.summary().total, 1, 'rejected task must not enter the queue');
  });

  // Steps 4-8: retrieve skills/knowledge, execute, verify, save, status updates.
  await checkAsync('STEP 4-8: agent retrieves skills, executes, verifies, saves; status updates', async () => {
    const tick = scheduler.tick(f.queue);
    assert.deepEqual(tick.dueTaskIds, [submitted.task.id], 'STEP 9a: scheduler identifies the due task');

    const report = await f.worker.runOnce();
    assert.equal(report.outcome, 'completed');
    assert.equal(report.status, 'COMPLETED');

    const done = f.queue.get(submitted.task.id);
    // STEP 4: skill retrieval is real — the plan carries resolved skills.
    assert.ok(Array.isArray(done.result.skills) && done.result.skills.length >= 3, 'agent must resolve its skills');
    assert.ok(done.result.skills.some((s) => s.id === 'market-intelligence'));
    assert.ok(done.result.memoryTrace, 'knowledge/memory trace must be present');
    // STEP 5: execution produced a real plan.
    assert.ok(done.result.planId);
    assert.equal(done.result.execution.modelInvoked, false, 'honest: deterministic plan path, no model invoked');
    // STEP 6: verification.
    assert.equal(done.verification.passed, true);
    assert.ok(done.verification.checks.length >= 3);
    // STEP 7: saved durably — a fresh queue instance reads the same result.
    const reloaded = createTaskQueue({ filePath: f.filePath, now: f.clock.now });
    assert.equal(reloaded.get(submitted.task.id).result.planId, done.result.planId);
    // STEP 8: status updates are recorded in the execution log.
    const events = done.executionLog.map((e) => e.event);
    assert.ok(events.includes('created'));
    assert.ok(events.includes('claimed'));
    assert.ok(events.includes('cycle:EXECUTE'));
    assert.ok(events.includes('cycle:VERIFY'));
    assert.ok(events.includes('cycle:RECORD'));
    assert.ok(events.includes('cycle:LEARN'));
    assert.ok(events.includes('cycle:CONTINUE'));
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.cycleStage, 'CONTINUE');
  });

  // Step 9: the next task is identified after the first completes.
  await checkAsync('STEP 9: scheduler identifies the next task after completion', async () => {
    const second = engine.submitTask(f.queue, { text: RESEARCH_TEXT, input: { question: 'Second research task' }, priority: 'P2' });
    const tick = scheduler.tick(f.queue);
    assert.deepEqual(tick.dueTaskIds, [second.task.id]);
    const report = await f.worker.runOnce();
    assert.equal(report.outcome, 'completed');
    assert.equal(f.queue.get(second.task.id).status, 'COMPLETED');
  });

  // Step 10: resume after a worker interruption, from the checkpoint.
  await checkAsync('STEP 10: task resumes after worker interruption with checkpoint intact', async () => {
    const third = engine.submitTask(f.queue, { text: RESEARCH_TEXT, input: { question: 'Interruption recovery task' } });
    const claimed = f.queue.claimNext({ workerId: 'worker-A' });
    assert.equal(claimed.id, third.task.id);
    f.queue.checkpoint(third.task.id, { workerId: 'worker-A', data: { step: 'plan_prepared' } });
    f.clock.advance(31000); // lease expires — worker interrupted
    const recovered = f.queue.recoverExpiredLeases();
    assert.deepEqual(recovered, [third.task.id]);
    const resumed = f.queue.claimNext({ workerId: 'worker-B' });
    assert.equal(resumed.status, 'RUNNING');
    assert.equal(resumed.checkpoint.data.step, 'plan_prepared', 'checkpoint survives interruption');
    const completed = f.queue.complete(third.task.id, { workerId: 'worker-B', result: { planId: 'plan_resumed' }, verification: { passed: true } });
    assert.equal(completed.status, 'COMPLETED');
  });

  // Approval gate end-to-end: high-impact task is never self-approved.
  await checkAsync('approval gate: high-impact task executes, waits, and completes only after approval', async () => {
    const highImpact = engine.submitTask(f.queue, { text: RESEARCH_TEXT, input: { question: 'High impact research' }, requiresApproval: true });
    const worker = createWorker({ queue: f.queue, workerId: 'worker-A', now: f.clock.now });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'awaiting_approval');
    const waiting = f.queue.get(highImpact.task.id);
    assert.equal(waiting.status, 'APPROVAL_WAITING');
    assert.ok(waiting.result.planId, 'result recorded for the approver');
    const approved = f.queue.resolveApproval(highImpact.task.id, { decision: 'APPROVE', approverId: 'founder' });
    assert.equal(approved.status, 'COMPLETED');
    assert.equal(approved.approval.approverId, 'founder');
  });

  // Scheduled execution without the admin portal: standalone worker script.
  await checkAsync('scheduled execution: standalone worker entry runs tasks with no portal open', async () => {
    const scheduled = engine.submitTask(f.queue, { text: RESEARCH_TEXT, input: { question: 'Scheduled execution task' } });
    const output = execFileSync(process.execPath, [
      resolve(import.meta.dirname, '../scripts/run-agent-loop.mjs'),
      '--queue', f.filePath,
      '--once',
      '--worker-id', 'worker-scheduled',
    ], { encoding: 'utf8' });
    const report = JSON.parse(output);
    assert.equal(report.mode, 'once');
    assert.ok(report.result.cycles >= 1, 'worker script executed due tasks');
    assert.equal(f.queue.get(scheduled.task.id).status, 'COMPLETED');
  });

  rmSync(f.dir, { recursive: true, force: true });

  console.log(`Agent loop end-to-end tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
