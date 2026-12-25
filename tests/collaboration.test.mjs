/**
 * Multi-Agent Collaboration & Department Operations Tests (RADARMatrix 2, Phase 4)
 *
 * Validates:
 *  - collaborative task teams: primary + supporting agents from routing
 *  - independent verifier selection (never on the executing team)
 *  - verifier independence enforcement
 *  - independent verification executed by the worker and recorded honestly
 *  - department leads assigned only from matching registered domains
 *  - department work queues reflect real task queue state
 *  - the /api/admin/departments endpoint
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const engine = require('../apps/mcp-server/src/runtime/agent-loop-engine.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

// Routes to radar_social_intelligence + market_analyst, mapping to
// radar_brand_growth_intelligence (primary) + succubus_research_intelligence
// (supporting), with an independent security verifier.
const COLLAB_TEXT = 'Analyze market research and manage Instagram community growth';

function makeRequest(method, url) {
  const request = Readable.from([]);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'viewer_000' };
  return request;
}
function makeResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body || ''; },
  };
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

  // --- team selection ---------------------------------------------------------
  const team = engine.selectTeam({ text: COLLAB_TEXT });
  check('collaborative routing selects a primary and a supporting agent', () => {
    assert.ok(team, 'team must be selected');
    assert.equal(team.primary.agentId, 'radar_brand_growth_intelligence');
    assert.deepEqual(team.supporting.map((s) => s.agentId), ['succubus_research_intelligence']);
  });
  check('verifier is independent of the executing team', () => {
    assert.ok(team.verifier, 'a verifier must be selected');
    const teamIds = [team.primary.agentId, ...team.supporting.map((s) => s.agentId)];
    assert.ok(!teamIds.includes(team.verifier.agentId), 'verifier must be outside the team');
    assert.equal(team.verifier.agentId, 'irus_security_intelligence');
  });
  check('verifier independence is enforced against manual assignment', () => {
    assert.throws(
      () => engine.validateCollaboration({ supportingAgentIds: [], verifierAgentId: 'radar_brand_growth_intelligence' }, 'radar_brand_growth_intelligence'),
      (e) => e.code === 'VERIFIER_NOT_INDEPENDENT',
    );
    assert.throws(
      () => engine.validateCollaboration({ supportingAgentIds: ['succubus_research_intelligence'], verifierAgentId: 'succubus_research_intelligence' }, 'radar_brand_growth_intelligence'),
      (e) => e.code === 'VERIFIER_NOT_INDEPENDENT',
    );
  });

  // --- collaborative submission and execution -----------------------------------
  const dir = mkdtempSync(join(tmpdir(), 'collab-'));
  const queue = createTaskQueue({ filePath: join(dir, 'tasks.json'), random: () => 1 });
  let submitted;
  await checkAsync('collaborative task carries primary, supporting and verifier', async () => {
    submitted = engine.submitTask(queue, {
      text: COLLAB_TEXT,
      input: { brief: COLLAB_TEXT, question: COLLAB_TEXT },
      collaborate: true,
      departmentId: 'music-marketing',
      requiresApproval: true,
    });
    assert.deepEqual(submitted.task.collaboration.supportingAgentIds, ['succubus_research_intelligence']);
    assert.equal(submitted.task.collaboration.verifierAgentId, 'irus_security_intelligence');
    assert.equal(submitted.task.departmentId, 'music-marketing');
  });
  await checkAsync('worker records independent verification from outside the team', async () => {
    const worker = createWorker({ queue, workerId: 'worker-A' });
    const report = await worker.runOnce();
    assert.equal(report.outcome, 'awaiting_approval');
    const task = queue.get(submitted.task.id);
    const iv = task.verification && task.verification.independentVerification;
    assert.ok(iv, 'independent verification must be recorded');
    assert.equal(iv.performed, true);
    assert.equal(iv.verifierAgentId, 'irus_security_intelligence');
    assert.equal(iv.independence, true);
    assert.ok(iv.checks.some((c) => c.check === 'independence' && c.passed));
    assert.ok(iv.checks.some((c) => c.check === 'result_present' && c.passed));
  });
  rmSync(dir, { recursive: true, force: true });

  // --- departments -----------------------------------------------------------------
  const departments = controlCentre.departmentOperations();
  check('all 18 departments are reported with honest lead state', () => {
    assert.equal(departments.length, 18);
    const withLead = departments.filter((d) => d.leadAgentId);
    assert.equal(withLead.length, 11, 'eleven departments have domain-matching leads');
    for (const dept of withLead) {
      const agent = eco.loadAgentRegistry().agents.find((a) => a.id === dept.leadAgentId);
      assert.ok(agent, `lead ${dept.leadAgentId} must exist in the ecosystem registry`);
      assert.equal(dept.lead.id, dept.leadAgentId);
    }
  });
  check('departments without a matching agent honestly report no lead', () => {
    const artist = departments.find((d) => d.id === 'artist-management');
    assert.equal(artist.leadAgentId, null);
    assert.equal(artist.lead, null);
    assert.ok(artist.leadReason.includes('No registered agent'));
  });
  check('radar_sonic_engine leads both audio departments per its mission', () => {
    const sonic = departments.find((d) => d.id === 'sonic-engine-audio');
    const podcast = departments.find((d) => d.id === 'podcast-broadcast');
    assert.equal(sonic.leadAgentId, 'radar_sonic_engine');
    assert.equal(podcast.leadAgentId, 'radar_sonic_engine');
  });

  // --- department work queues ---------------------------------------------------------
  const dir2 = mkdtempSync(join(tmpdir(), 'dept-queue-'));
  const queue2 = createTaskQueue({ filePath: join(dir2, 'tasks.json'), random: () => 1 });
  queue2.enqueue({ kind: 'agent.plan', agentId: 'radar_sonic_engine', input: { brief: 'audio task' }, departmentId: 'sonic-engine-audio' });
  queue2.enqueue({ kind: 'agent.plan', agentId: 'radar_sonic_engine', input: { brief: 'podcast task' }, departmentId: 'podcast-broadcast' });
  queue2.enqueue({ kind: 'agent.plan', agentId: 'succubus_research_intelligence', input: { question: 'unassigned dept' } });
  const ops = controlCentre.departmentOperations({ taskQueue: queue2 });
  check('department work queues reflect real tasks by department', () => {
    const sonic = ops.find((d) => d.id === 'sonic-engine-audio');
    assert.equal(sonic.tasks.total, 1);
    assert.equal(sonic.tasks.byStatus.QUEUED, 1);
    const podcast = ops.find((d) => d.id === 'podcast-broadcast');
    assert.equal(podcast.tasks.total, 1);
    const executive = ops.find((d) => d.id === 'executive-intelligence');
    assert.equal(executive.tasks.total, 0, 'task without departmentId is not attributed');
  });
  rmSync(dir2, { recursive: true, force: true });

  // --- endpoint -------------------------------------------------------------------------
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null });
  await checkAsync('GET /api/admin/departments returns department operations', async () => {
    const response = makeResponse();
    await handler(makeRequest('GET', '/api/admin/departments'), response);
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.success, true);
    assert.equal(body.data.length, 18);
  });

  console.log(`Collaboration & department tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
