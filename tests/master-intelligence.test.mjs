/**
 * Master Intelligence Orchestration Runtime Tests
 *
 * Covers: domain classification, consequential-action detection, intake
 * planning, task enqueueing, status tracking, approval queue, and the
 * system status summary. Verifies that planning is honest (no false
 * execution claims) and that consequential actions require founder approval.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const {
  createMasterIntelligence,
  classifyDomain,
  detectConsequential,
  MasterIntelligenceError,
} = require('../apps/mcp-server/src/runtime/master-intelligence.cjs');

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mi-test-'));
  const filePath = join(dir, 'tasks.json');
  let current = new Date('2026-12-18T20:00:00.000Z').getTime();
  const clock = {
    now: () => new Date(current),
    advance: (ms) => { current += ms; },
  };
  const queue = createTaskQueue({ filePath, now: clock.now, baseMs: 1000, maxMs: 60000, random: () => 1, leaseMs: 30000 });
  const mi = createMasterIntelligence({ queue, now: clock.now });
  return { dir, filePath, clock, queue, mi };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- domain classification -------------------------------------------------
  check('classifies engineering domain', () => {
    const result = classifyDomain('fix the bug in the API endpoint and deploy to cloudflare');
    assert.equal(result.domain, 'engineering');
    assert.ok(result.scores.engineering >= 2);
  });

  check('classifies marketing domain', () => {
    const result = classifyDomain('plan a social media marketing campaign for Instagram');
    assert.equal(result.domain, 'marketing');
  });

  check('classifies security domain', () => {
    const result = classifyDomain('audit the repository for security vulnerabilities');
    assert.equal(result.domain, 'security');
  });

  check('defaults to general for unmatched input', () => {
    const result = classifyDomain('hello world');
    assert.equal(result.domain, 'general');
  });

  // --- consequential action detection ----------------------------------------
  check('detects publish as consequential', () => {
    const result = detectConsequential('publish this to the production website');
    assert.ok(result.includes('publish'));
  });

  check('detects deploy_production as consequential', () => {
    const result = detectConsequential('deploy production changes now');
    assert.ok(result.length > 0);
  });

  check('detects advertising spend as consequential', () => {
    const result = detectConsequential('run advertising spend on meta ads');
    assert.ok(result.includes('advertising_spend'));
  });

  check('does not flag plain analysis as consequential', () => {
    const result = detectConsequential('analyze the code and draft a report');
    assert.equal(result.length, 0);
  });

  // --- intake: plan only (no enqueue) ----------------------------------------
  check('intake produces a plan without enqueueing by default', () => {
    const f = makeFixture();
    const result = f.mi.intake('research current trends for African artists');
    assert.equal(result.execution.mode, 'plan_only');
    assert.equal(result.execution.tasksEnqueued.length, 0);
    assert.ok(result.requestId.startsWith('req_'));
    assert.ok(result.classification.domain);
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('intake flags consequential requests for approval', () => {
    const f = makeFixture();
    const result = f.mi.intake('publish a blog post to the production site');
    assert.equal(result.approvalGate.required, true);
    assert.ok(result.approvalGate.matchedSignals.includes('publish'));
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('intake rejects empty request', () => {
    const f = makeFixture();
    assert.throws(() => f.mi.intake(''), (e) => e instanceof MasterIntelligenceError && e.code === 'INVALID_REQUEST');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  // --- intake: enqueue tasks --------------------------------------------------
  check('intake with enqueue=true persists tasks to the queue', () => {
    const f = makeFixture();
    const result = f.mi.intake('debug the authentication error in the API', { enqueue: true, priority: 'P1' });
    assert.equal(result.execution.mode, 'enqueued');
    assert.ok(result.execution.tasksEnqueued.length > 0);
    const tasks = f.queue.list();
    assert.ok(tasks.length > 0);
    // All enqueued tasks share the correlationId.
    for (const t of result.execution.tasksEnqueued) {
      const task = f.queue.get(t.taskId);
      assert.equal(task.correlationId, result.requestId);
    }
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('enqueued consequential tasks require approval', () => {
    const f = makeFixture();
    const result = f.mi.intake('delete all user data from the database', { enqueue: true });
    for (const t of result.execution.tasksEnqueued) {
      const task = f.queue.get(t.taskId);
      assert.equal(task.requiresApproval, true);
    }
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  // --- status tracking ---------------------------------------------------------
  check('status returns task counts for a request', () => {
    const f = makeFixture();
    const result = f.mi.intake('debug the authentication error in the API', { enqueue: true });
    const status = f.mi.status(result.requestId);
    assert.equal(status.requestId, result.requestId);
    assert.ok(status.taskCount > 0);
    assert.ok(status.statusCounts.QUEUED >= 1);
    assert.equal(status.overallStatus, 'IN_PROGRESS');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('status throws for unknown request', () => {
    const f = makeFixture();
    assert.throws(() => f.mi.status('req_nonexistent'), (e) => e.code === 'REQUEST_NOT_FOUND');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  // --- approval queue ----------------------------------------------------------
  check('approvalQueue lists APPROVAL_WAITING tasks', () => {
    const f = makeFixture();
    // Enqueue a task that requires approval, then move it to APPROVAL_WAITING.
    const task = f.queue.enqueue({
      kind: 'agent.plan',
      agentId: 'succubus_research_intelligence',
      input: { question: 'test' },
      requiresApproval: true,
    });
    f.queue.claimNext({ workerId: 'w1' });
    f.queue.requestApproval(task.id, { reason: 'test approval' });
    const queue = f.mi.approvalQueue();
    assert.equal(queue.length, 1);
    assert.equal(queue[0].taskId, task.id);
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('approve resolves an approval gate', () => {
    const f = makeFixture();
    const task = f.queue.enqueue({
      kind: 'agent.plan',
      agentId: 'succubus_research_intelligence',
      input: { question: 'test' },
      requiresApproval: true,
    });
    f.queue.claimNext({ workerId: 'w1' });
    f.queue.requestApproval(task.id, { reason: 'test' });
    const result = f.mi.approve(task.id, { approvedBy: 'founder' });
    assert.equal(result.status, 'COMPLETED');
    assert.equal(result.approval.decision, 'APPROVE');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('reject cancels an approval gate', () => {
    const f = makeFixture();
    const task = f.queue.enqueue({
      kind: 'agent.plan',
      agentId: 'succubus_research_intelligence',
      input: { question: 'test' },
      requiresApproval: true,
    });
    f.queue.claimNext({ workerId: 'w1' });
    f.queue.requestApproval(task.id, { reason: 'test' });
    const result = f.mi.reject(task.id, { rejectedBy: 'founder', reason: 'not needed' });
    assert.equal(result.status, 'CANCELLED');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('approve requires an approver', () => {
    const f = makeFixture();
    assert.throws(() => f.mi.approve('task_1', {}), (e) => e.code === 'APPROVER_REQUIRED');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  // --- system status -----------------------------------------------------------
  check('systemStatus summarizes queue state', () => {
    const f = makeFixture();
    f.queue.enqueue({ kind: 'agent.plan', agentId: 'succubus_research_intelligence', input: {} });
    f.queue.enqueue({ kind: 'agent.plan', agentId: 'succubus_research_intelligence', input: {}, priority: 'P0' });
    const summary = f.mi.systemStatus();
    assert.equal(summary.totalTasks, 2);
    assert.ok(summary.statusCounts.QUEUED >= 2);
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  // --- workforce map wiring (Phase F -> Master Intelligence routing) ----------
  check('intake resolves the responsible department from the workforce map', () => {
    const f = makeFixture();
    const result = f.mi.intake('Manage the community discord and fan engagement for our artists');
    assert.equal(result.workforce.available, true);
    assert.equal(result.workforce.department.id, 'community-relationships');
    assert.equal(result.workforce.department.leadAgentId, 'radar_community_intelligence');
    assert.equal(result.workforce.mapVersion, '1.1.0');
    assert.ok(result.workforce.departmentAgents.some((a) => a.id === 'radar_community_intelligence'));
    assert.equal(result.workforce.unresolvedSkills.length, 0);
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('intake enriches selected agents with workforce profile (skills, knowledge, policy)', () => {
    const f = makeFixture();
    const result = f.mi.intake('Debug the production outage and fix the regression in the API');
    assert.equal(result.workforce.available, true);
    assert.equal(result.workforce.department.id, 'project-engineering');
    assert.ok(result.workforce.selectedAgents.length > 0);
    const selected = result.workforce.selectedAgents[0];
    assert.ok(selected.requiredSkills.length > 0);
    assert.ok(selected.knowledgeSources.length > 0);
    assert.equal(selected.executionPolicy.mode, 'prepare_only');
    assert.ok(selected.verificationCriteria.length > 0);
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('intake records the responsible agent when router pick is outside the department', () => {
    const f = makeFixture();
    const result = f.mi.intake('Manage the community discord and fan engagement for our artists');
    assert.ok(result.workforce.responsibleAgent);
    assert.equal(result.workforce.responsibleAgent.agentId, 'radar_community_intelligence');
    assert.equal(result.workforce.responsibleAgent.operationalHealthState, 'PROPOSED');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('enqueued tasks carry the workforce department id', () => {
    const f = makeFixture();
    const result = f.mi.intake('Debug the production outage and fix the regression in the API', { enqueue: true });
    assert.ok(result.execution.tasksEnqueued.length > 0);
    const task = f.queue.get(result.execution.tasksEnqueued[0].taskId);
    assert.equal(task.workforceDepartmentId, 'project-engineering');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  check('intake degrades honestly when the workforce map is unavailable', () => {
    const f = makeFixture();
    const mi = createMasterIntelligence({ queue: f.queue, workforceModule: { capabilityMap() { throw new Error('no map'); } } });
    const result = mi.intake('Debug the production outage and fix the regression in the API');
    assert.equal(result.workforce.available, false);
    assert.ok(result.workforce.reason.includes('WORKFORCE_MAP_UNAVAILABLE'));
    assert.equal(result.execution.mode, 'plan_only');
    f.dir && rmSync(f.dir, { recursive: true, force: true });
  });

  return { passed, failed };
}
