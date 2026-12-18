/**
 * Event Gateway — Local Worker-bundle compatibility test entry (Phase F).
 *
 * LOCAL TEST ONLY (wrangler.event-gateway.test.toml). Never deploy this
 * entry. It proves inside real Workerd that:
 *   - the bundled executor produces deterministic plans with modelInvoked:false
 *   - the full route → dispatch → D1 task → execute pipeline runs with
 *     bundled registries and no node:fs host access
 */

import loopEngine from "../agent-loop-engine.cjs";
import { createWorker } from "../worker.cjs";
import type { D1Binding } from "./d1-event-store.ts";
import { createD1TaskQueue } from "./d1-task-queue.ts";
import { configureBundledRouting, bundledRegistryContext, createBundledAgentPlanExecutor } from "./event-gateway-executor.ts";

interface TestEnv {
  readonly TEST_DB: D1Binding;
}

const SAMPLE_INPUT = {
  request: 'repository code engineering commit changes repository stayAKTiV/RADARMatrix',
  assignment: 'local worker bundle compatibility test',
};

async function executorRoute(): Promise<Response> {
  const execute = createBundledAgentPlanExecutor();
  const result = await execute({ id: 'task_local_executor', agentId: 'radarforge_engineering_orchestrator', input: SAMPLE_INPUT, projectId: null });
  return Response.json({
    ok: true,
    planId: result.output?.planId || null,
    status: result.output?.status || null,
    modelInvoked: result.modelInvoked === true,
    verificationPassed: result.verification?.passed === true,
    skillsResolved: Array.isArray(result.output?.skills) ? result.output.skills.length : 0,
  });
}

async function pipelineRoute(env: TestEnv): Promise<Response> {
  configureBundledRouting();
  const queue = createD1TaskQueue(env.TEST_DB, {});
  const submitted = await loopEngine.submitTaskAsync(queue, {
    text: SAMPLE_INPUT.request,
    input: { ...SAMPLE_INPUT },
    ...bundledRegistryContext(),
  });
  const worker = createWorker({
    queue,
    workerId: 'local-bundle-test',
    executors: { 'agent.plan': createBundledAgentPlanExecutor() },
  });
  const report = await worker.runOnce();
  const task = await queue.get(submitted.task.id);
  return Response.json({
    ok: true,
    agentId: submitted.resolution.agentId,
    outcome: report.outcome,
    status: task.status,
    modelInvoked: report.modelInvoked === true,
    planId: task.result?.planId || null,
    skillsResolved: Array.isArray(task.result?.skills) ? task.result.skills.length : 0,
  });
}

export default {
  async fetch(request: Request, env: TestEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/healthz') {
      return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
    }
    if (request.method === 'POST' && url.pathname === '/__local-test/executor') {
      return executorRoute();
    }
    if (request.method === 'POST' && url.pathname === '/__local-test/pipeline') {
      return pipelineRoute(env);
    }
    return Response.json({ error: 'not_found' }, { status: 404 });
  },
};
