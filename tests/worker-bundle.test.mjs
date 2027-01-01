/**
 * Worker Bundle Compatibility Tests (Phase F)
 *
 * Node-level verification that the data and injection points the Cloudflare
 * Worker bundle relies on are correct:
 *   - bundled registries exactly match the source JSON files (no drift)
 *   - routing supports validated registry injection and lazy file fallback
 *   - adapters plan with fully injected registries (no filesystem defaults)
 *   - the bundled executor factory produces honest deterministic plans
 *   - gateway context registries flow through routing and dispatch
 *
 * The real Workerd runtime verification lives in
 * tests/event-gateway-worker-local.test.mjs (npm run test:event-gateway-worker-local).
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const routing = require('../apps/mcp-server/src/runtime/agent-routing.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');
const adapters = require('../apps/mcp-server/src/runtime/agent-adapters.cjs');
const memory = require('../apps/mcp-server/src/runtime/memory-store.cjs');
const { createWebhookGateway } = require('../apps/mcp-server/src/runtime/webhooks/webhook-gateway.cjs');
const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
const { agentRegistry, routingRegistry, integrationCatalogue } = await import('../apps/mcp-server/src/runtime/webhooks/bundled-registries.ts');
const { configureBundledRouting, bundledRegistryContext, createBundledAgentPlanExecutor } = await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-executor.ts');
const { createD1EventStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-event-store.ts');
const workerEntry = (await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts')).default;
const { unconfiguredExecutor } = await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts');

function createD1Shim() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const migration of ['0002_event_gateway.sql', '0003_agent_operations.sql', '0008_canonical_task_envelope.sql']) {
    db.exec(readFileSync(new URL(`../apps/mcp-server/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...v) { values = v; return statement; },
      async run() { const r = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(c) { const row = db.prepare(sql).get(...values); if (!row) return null; return c ? row[c] : row; },
    };
    return statement;
  }
  return { db, prepare, async batch() {}, async exec(sql) { db.exec(sql); } };
}

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

const SAMPLE_INPUT = {
  request: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
  assignment: 'worker bundle test',
};

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  check('bundled registries exactly match the source JSON files', () => {
    assert.deepEqual(agentRegistry, readJson('../apps/agent-skills/agent-registry.json'));
    assert.deepEqual(routingRegistry, readJson('../apps/agent-skills/registry.json'));
    assert.deepEqual(integrationCatalogue, readJson('../apps/agent-skills/integration-catalogue.json'));
  });
  check('routing registry injection is validated and restores file fallback', () => {
    routing.setRegistry(routingRegistry);
    const injected = routing.planTask(SAMPLE_INPUT.request);
    assert.equal(injected.status, 'planned');
    assert.ok(injected.assignments.length > 0);
    routing.setRegistry(null); // restore lazy file-backed loading
    const fallback = routing.planTask(SAMPLE_INPUT.request);
    assert.equal(fallback.status, 'planned');
    assert.throws(() => routing.setRegistry({ schemaVersion: 999 }), /schema is invalid/);
    routing.setRegistry(null);
  });
  check('resolveSkill returns metadata without touching the filesystem; file stays lazy', () => {
    const resolved = eco.resolveSkill('application-engineering', routingRegistry);
    assert.equal(resolved.skill.id, 'application-engineering');
    assert.equal(typeof resolved.file, 'string', 'file getter still works in Node');
  });
  await checkAsync('adapter registry plans with fully injected registries', async () => {
    const auditLog = eco.createAuditLog();
    const registry = adapters.createAdapterRegistry({
      registry: agentRegistry,
      skillRegistry: routingRegistry,
      catalogueData: integrationCatalogue,
      auditLog,
      memoryStore: memory.createMemoryStore({ registry: agentRegistry, auditLog }),
    });
    const adapter = registry.get('radarforge_engineering_orchestrator');
    assert.equal(adapter.validate().valid, true);
    const plan = adapter.plan({ ...SAMPLE_INPUT });
    assert.equal(plan.status, 'PLANNED');
    assert.equal(plan.execution.modelInvoked, false);
    assert.equal(plan.execution.sideEffectsPerformed, false);
    assert.ok(plan.skills.length > 0, 'skills resolved from injected registry');
  });
  await checkAsync('bundled executor factory produces honest deterministic plans', async () => {
    const execute = createBundledAgentPlanExecutor();
    const result = await execute({ id: 'task_bundle_test', agentId: 'radarforge_engineering_orchestrator', input: { ...SAMPLE_INPUT }, projectId: null });
    assert.equal(result.modelInvoked, false);
    assert.equal(result.output.status, 'PLANNED');
    assert.ok(result.output.planId);
    assert.equal(result.verification.passed, true);
  });
  await checkAsync('gateway context registries flow through routing and dispatch', async () => {
    const crypto = await import('node:crypto');
    const shim = createD1Shim();
    const queue = createD1TaskQueue(shim, {});
    const stores = createD1EventStore(shim, {});
    const gateway = createWebhookGateway({
      inbox: stores.inbox,
      idempotency: stores.idempotency,
      audit: stores.audit,
      taskQueue: queue,
      providerConfigs: { github: { secret: 'bundle-test-secret' } },
    });
    configureBundledRouting();
    const payload = { ref: 'refs/heads/main', repository: { full_name: 'stayAKTiV/RADARMatrix' }, commits: [{ id: 'abc', message: 'c' }] };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = crypto.createHmac('sha256', 'bundle-test-secret').update(rawBody).digest('hex');
    const response = await gateway.handleRequest({
      provider: 'github', method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${signature}`,
        'x-github-delivery': 'bundle-delivery-1',
        'x-github-event': 'push',
      },
      rawBody,
      context: bundledRegistryContext(),
    });
    assert.equal(response.status, 202);
    assert.equal(response.body.status, 'ACKNOWLEDGED');
    const tasks = await queue.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].agentId, 'radarforge_engineering_orchestrator');
    assert.ok(tasks[0].input.resolution.skillIds.length > 0);
  });

  await checkAsync('unknown-agent failure classification is deterministic even for ids containing error-code digits', async () => {
    const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
    const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'unknown-agent-'));
    try {
      const queue = createTaskQueue({ filePath: join(dir, 'tasks.json') });
      // Regression: classifyError scans messages; random task ids containing
      // digit sequences (503/500/401/429) must never flip a PERMANENT
      // UNKNOWN_AGENT failure into a retry.
      for (const id of ['task_503_unknown', 'task_500_unknown', 'task_401_unknown', 'task_429_unknown']) {
        await queue.enqueue({ id, kind: 'agent.plan', agentId: 'no_such_agent', input: { request: 'x' }, priority: 'P2' });
      }
      const worker = createWorker({ queue, workerId: 'bundle-unknown-agent' });
      await worker.runUntilIdle({ maxCycles: 10 });
      const tasks = queue.list();
      assert.equal(tasks.length, 4);
      for (const task of tasks) {
        assert.equal(task.status, 'DEAD_LETTER', `${task.id} must dead-letter permanently, never retry`);
        assert.equal(task.lastError.class, 'PERMANENT');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  await checkAsync('worker entry default executor completes a valid task end-to-end', async () => {
    const { createD1TaskQueue } = await import('../apps/mcp-server/src/runtime/webhooks/d1-task-queue.ts');
    const loopEngine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');
    const shim = createD1Shim();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'true', GITHUB_WEBHOOK_SECRET: 'bundle-test-secret' };
    const queue = createD1TaskQueue(shim, {});
    const submitted = await loopEngine.submitTaskAsync(queue, {
      text: SAMPLE_INPUT.request,
      input: { ...SAMPLE_INPUT },
      ...bundledRegistryContext(),
    });
    await workerEntry.queue({ messages: [{ id: 'msg-wired', body: { taskId: submitted.task.id } }] }, env);
    const task = await queue.get(submitted.task.id);
    assert.equal(task.status, 'COMPLETED', 'wired default executor must complete a valid task');
    assert.ok(task.result && task.result.planId, 'deterministic plan recorded');
    assert.equal(task.result.execution.modelInvoked, false, 'honest: no model invoked');
    assert.equal(task.verification.passed, true);
  });
  await checkAsync('unconfigured executor fail-closed classification is deterministic for digit-containing ids', async () => {
    const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
    const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'unconfigured-'));
    try {
      const queue = createTaskQueue({ filePath: join(dir, 'tasks.json') });
      for (const id of ['task_503_unwired', 'task_500_unwired', 'task_401_unwired', 'task_429_unwired']) {
        await queue.enqueue({ id, kind: 'agent.plan', agentId: 'radarforge_engineering_orchestrator', input: { ...SAMPLE_INPUT }, priority: 'P2' });
      }
      const worker = createWorker({ queue, workerId: 'unwired-test', executors: { 'agent.plan': unconfiguredExecutor } });
      await worker.runUntilIdle({ maxCycles: 10 });
      for (const task of queue.list()) {
        assert.equal(task.status, 'DEAD_LETTER', `${task.id} must dead-letter permanently when no executor is wired`);
        assert.equal(task.lastError.class, 'PERMANENT');
        assert.match(task.lastError.message, /executor/, 'honest no-executor failure message');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log(`Worker bundle tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
