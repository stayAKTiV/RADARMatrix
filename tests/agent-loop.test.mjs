/**
 * Agent Loop State Model Tests (RADAR_AGENT_LOOP, Phase 1)
 *
 * Covers the pure state machine: task statuses and legal transitions, terminal
 * states, the operating cycle stages, priority ordering, error classification,
 * retry backoff, and the registered department catalogue.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const loop = require('../apps/mcp-server/src/runtime/agent-loop.cjs');

const REGISTRY = JSON.parse(readFileSync(resolve(import.meta.dirname, '../apps/agent-skills/registry.json'), 'utf8'));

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

  // --- statuses and transitions -------------------------------------------
  check('all nine task statuses are defined', () => {
    assert.deepEqual(loop.TASK_STATUSES, ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'SUSPENDED', 'APPROVAL_WAITING', 'RETRYABLE', 'DEAD_LETTER']);
  });
  check('terminal states have no outgoing transitions', () => {
    for (const status of ['COMPLETED', 'CANCELLED', 'DEAD_LETTER']) {
      assert.equal(loop.isTerminal(status), true);
      assert.deepEqual(loop.TRANSITIONS[status], []);
    }
  });
  check('illegal transitions are refused', () => {
    assert.throws(
      () => loop.transitionTask({ status: 'QUEUED' }, 'COMPLETED'),
      (e) => e.code === 'ILLEGAL_TRANSITION',
    );
    assert.throws(
      () => loop.transitionTask({ status: 'COMPLETED' }, 'RUNNING'),
      (e) => e.code === 'ILLEGAL_TRANSITION',
    );
  });
  check('legal transitions apply without mutating the input task', () => {
    const task = { id: 't1', status: 'QUEUED' };
    const running = loop.transitionTask(task, 'RUNNING', { now: () => '2026-12-18T20:00:00.000Z' });
    assert.equal(running.status, 'RUNNING');
    assert.equal(task.status, 'QUEUED', 'input must not be mutated');
    assert.equal(running.startedAt, '2026-12-18T20:00:00.000Z');
  });
  check('unknown statuses are rejected', () => {
    assert.throws(() => loop.transitionTask({ status: 'QUEUED' }, 'PAUSED'), (e) => e.code === 'UNKNOWN_STATUS');
  });

  // --- operating cycle ------------------------------------------------------
  check('cycle stages are the controlled ordered list', () => {
    assert.deepEqual(loop.CYCLE_STAGES, ['OBSERVE', 'UNDERSTAND', 'PRIORITISE', 'PLAN', 'ASSIGN', 'EXECUTE', 'VERIFY', 'RECORD', 'LEARN', 'CONTINUE']);
  });
  check('cycle advances forward one stage at a time', () => {
    let task = { cycleStage: 'OBSERVE' };
    task = loop.advanceCycle(task);
    assert.equal(task.cycleStage, 'UNDERSTAND');
    task = loop.advanceCycle(task);
    assert.equal(task.cycleStage, 'PRIORITISE');
  });
  check('cycle cannot advance past CONTINUE', () => {
    assert.throws(() => loop.advanceCycle({ cycleStage: 'CONTINUE' }), (e) => e.code === 'CYCLE_COMPLETE');
  });

  // --- priorities -----------------------------------------------------------
  check('priorities order P0 highest to P4 lowest', () => {
    const tasks = [{ priority: 'P3' }, { priority: 'P0' }, { priority: 'P1' }, { priority: 'P4' }, { priority: 'P2' }];
    tasks.sort((a, b) => loop.comparePriority(a.priority, b.priority));
    assert.deepEqual(tasks.map((t) => t.priority), ['P0', 'P1', 'P2', 'P3', 'P4']);
  });
  check('invalid priorities are rejected', () => {
    assert.throws(() => loop.createTask({ kind: 'x', priority: 'P9' }), (e) => e.code === 'INVALID_PRIORITY');
  });

  // --- error classification -------------------------------------------------
  check('error classes follow the controlled vocabulary', () => {
    assert.equal(loop.classifyError({ code: 'RATE_LIMIT', message: '429 too many requests' }), 'RATE_LIMIT');
    assert.equal(loop.classifyError({ message: '401 unauthorized invalid api key' }), 'AUTHENTICATION');
    assert.equal(loop.classifyError({ message: '403 forbidden permission denied' }), 'PERMISSION');
    assert.equal(loop.classifyError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), 'TRANSIENT');
    assert.equal(loop.classifyError({ message: 'provider outage 503 unavailable' }), 'PROVIDER_OUTAGE');
    assert.equal(loop.classifyError({ code: 'INVALID_INPUT', message: 'bad request schema' }), 'INVALID_INPUT');
    assert.equal(loop.classifyError({ message: 'approval required from approver' }), 'APPROVAL_REQUIRED');
    assert.equal(loop.classifyError(new Error('some unknown catastrophic thing')), 'PERMANENT');
  });
  check('only transient classes are retryable', () => {
    assert.equal(loop.isRetryableClass('TRANSIENT'), true);
    assert.equal(loop.isRetryableClass('RATE_LIMIT'), true);
    assert.equal(loop.isRetryableClass('PROVIDER_OUTAGE'), true);
    for (const cls of ['PERMANENT', 'AUTHENTICATION', 'PERMISSION', 'INVALID_INPUT', 'VALIDATION_FAILURE', 'APPROVAL_REQUIRED']) {
      assert.equal(loop.isRetryableClass(cls), false, `${cls} must never be retried`);
    }
  });

  // --- backoff ---------------------------------------------------------------
  check('backoff grows exponentially and is capped', () => {
    const random = () => 1; // max jitter for determinism
    const first = new Date(loop.nextRetryAt({ attempt: 1, now: 0, baseMs: 1000, maxMs: 60000, random })).getTime();
    const second = new Date(loop.nextRetryAt({ attempt: 2, now: 0, baseMs: 1000, maxMs: 60000, random })).getTime();
    const eighth = new Date(loop.nextRetryAt({ attempt: 8, now: 0, baseMs: 1000, maxMs: 60000, random })).getTime();
    assert.ok(second > first, 'backoff must grow');
    assert.ok(eighth <= 60000, 'backoff must be capped at maxMs');
  });
  check('backoff rejects invalid attempts', () => {
    assert.throws(() => loop.nextRetryAt({ attempt: 0 }), (e) => e.code === 'INVALID_ATTEMPT');
  });

  // --- task creation ----------------------------------------------------------
  check('new tasks start QUEUED at OBSERVE with controlled defaults', () => {
    const task = loop.createTask({ kind: 'agent.plan', agentId: 'a' }, { now: () => '2026-12-18T20:00:00.000Z', id: 't1' });
    assert.equal(task.status, 'QUEUED');
    assert.equal(task.cycleStage, 'OBSERVE');
    assert.equal(task.priority, 'P2');
    assert.equal(task.maxAttempts, 3);
    assert.equal(task.attempts, 0);
    assert.equal(task.requiresApproval, false);
    assert.equal(task.executionLog.length, 1);
  });

  // --- department catalogue ---------------------------------------------------
  check('all 18 departments are registered with unique ids and capabilities', () => {
    assert.equal(REGISTRY.departments.length, 18);
    const ids = REGISTRY.departments.map((d) => d.id);
    assert.equal(new Set(ids).size, 18, 'department ids must be unique');
    for (const dept of REGISTRY.departments) {
      assert.ok(dept.name && dept.capabilities.length > 0, `${dept.id} must have a name and capabilities`);
      assert.equal(dept.status, 'CATALOGUED', 'cataloguing must not activate agents');
    }
  });
  check('departments cover every required letter A-R', () => {
    const letters = REGISTRY.departments.map((d) => d.letter).sort();
    assert.deepEqual(letters, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R']);
  });
  check('sonic engine department includes the registered project capability', () => {
    const dept = REGISTRY.departments.find((d) => d.id === 'sonic-engine-audio');
    assert.ok(dept.capabilities.includes('RADAR Sonic Engine'));
    assert.ok(dept.capabilities.includes('Ambient Sound Design'));
  });

  console.log(`Agent loop state model tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
