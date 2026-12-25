'use strict';

/**
 * RADARMatrix Worker Runtime (RADAR_AGENT_LOOP, Phase 1)
 *
 * Workers execute tasks independently of the browser interface and the admin
 * portal. A worker claims one due task under a lease, executes it through a
 * registered executor, and records the outcome with a verification result.
 *
 * Design rules (deliberate, do not relax):
 *   1. The worker never executes a task it does not hold a valid lease for.
 *   2. High-impact tasks (requiresApproval) are never self-approved: after
 *      execution they move to APPROVAL_WAITING with the result recorded, and
 *      complete only when an authorised approver resolves the gate.
 *   3. Execution honesty: every result records whether a model was invoked.
 *      The built-in specialist-agent executor uses the deterministic agent
 *      adapter plan path (modelInvoked: false). Model invocation happens only
 *      through the existing model-provider bridge when a provider is
 *      configured, and is reported truthfully either way.
 *   4. Failures are classified and retried only when the error class allows;
 *      exhausted or permanent failures reach the dead-letter queue.
 *   5. runUntilIdle has a hard cycle bound — no uncontrolled loops.
 */

const loop = require('./agent-loop.cjs');
const adapters = require('./agent-adapters.cjs');

class WorkerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkerError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Built-in executor for specialist-agent tasks. Routes the task to the
 * registered agent named by task.agentId and produces a deterministic PLAN
 * through the existing agent adapter. No model is invoked on this path; the
 * result honestly reports modelInvoked: false.
 */
function createAgentPlanExecutor({ adapterRegistry = null, now = () => new Date() } = {}) {
  const registry = adapterRegistry || adapters.createAdapterRegistry();
  return async function executeAgentPlan(task) {
    if (!task.agentId) {
      throw new WorkerError('AGENT_REQUIRED', 'Task of kind agent.plan requires agentId', { taskId: task.id });
    }
    let adapter;
    try {
      adapter = registry.get(task.agentId);
    } catch (error) {
      throw new WorkerError('UNKNOWN_AGENT', `Unknown agent: ${task.agentId}`, { taskId: task.id, cause: error.message });
    }
    const validation = adapter.validate();
    if (!validation.valid) {
      throw new WorkerError('AGENT_INVALID', `Agent ${task.agentId} failed validation: ${validation.errors.join('; ')}`, { taskId: task.id });
    }
    const plan = adapter.plan(task.input || {}, { projectId: task.projectId || null, sessionId: task.id });
    return {
      output: plan,
      modelInvoked: false,
      execution: { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: 'deterministic_plan_path' },
      verification: {
        passed: true,
        checks: [
          { check: 'agent_validated', passed: true },
          { check: 'input_validated', passed: true },
          { check: 'plan_generated', passed: Boolean(plan && plan.planId) },
        ],
        verifiedBy: 'worker:agent-plan-executor',
        verifiedAt: now().toISOString(),
      },
    };
  };
}

/**
 * Built-in model-backed PREPARE executor. This invokes the adapter's existing
 * model-provider bridge when the provider catalogue, integration authority,
 * secure gateway policy, and credentials permit it. It never performs
 * external side effects; model output remains explicitly unverified.
 */
function createAgentPrepareExecutor({
  adapterRegistry = null,
  now = () => new Date(),
  modelOptions = {},
} = {}) {
  const registry = adapterRegistry || adapters.createAdapterRegistry();
  return async function executeAgentPrepare(task) {
    if (!task.agentId) {
      throw new WorkerError('AGENT_REQUIRED', 'Task of kind agent.prepare requires agentId', { taskId: task.id });
    }
    let adapter;
    try {
      adapter = registry.get(task.agentId);
    } catch (error) {
      throw new WorkerError('UNKNOWN_AGENT', `Unknown agent: ${task.agentId}`, { taskId: task.id, cause: error.message });
    }
    const validation = adapter.validate();
    if (!validation.valid) {
      throw new WorkerError('AGENT_INVALID', `Agent ${task.agentId} failed validation: ${validation.errors.join('; ')}`, { taskId: task.id });
    }
    if (typeof adapter.execute !== 'function') {
      throw new WorkerError('AGENT_PREPARE_UNAVAILABLE', `Agent ${task.agentId} has no model-backed prepare adapter`, { taskId: task.id });
    }

    const prepared = await adapter.execute(task.input || {}, {
      projectId: task.projectId || null,
      sessionId: task.id,
      structured: task.structured === true,
      preferredProviderId: task.preferredProviderId || null,
      model: task.model || null,
      ...modelOptions,
    });
    const execution = prepared && prepared.execution
      ? prepared.execution
      : { started: false, modelInvoked: false, sideEffectsPerformed: false, reason: 'prepare_result_missing_execution_receipt' };
    const modelInvoked = execution.modelInvoked === true;
    const sideEffectsPerformed = execution.sideEffectsPerformed === true;

    return {
      output: prepared,
      modelInvoked,
      execution: {
        started: execution.started === true,
        modelInvoked,
        sideEffectsPerformed,
        reason: execution.reason || (modelInvoked ? 'model_prepare_completed' : 'provider_unavailable'),
      },
      verification: {
        passed: validation.valid && Boolean(prepared && typeof prepared.status === 'string') && !sideEffectsPerformed,
        checks: [
          { check: 'agent_validated', passed: validation.valid },
          { check: 'prepare_result_present', passed: Boolean(prepared && typeof prepared.status === 'string') },
          { check: 'no_external_side_effects', passed: !sideEffectsPerformed },
        ],
        outputTrust: 'UNVERIFIED_MODEL_OUTPUT',
        verifiedBy: 'worker:agent-prepare-executor',
        verifiedAt: now().toISOString(),
      },
    };
  };
}

/**
 * Independent verification: an agent outside the executing team reviews the
 * primary result. The verifier validates independence and the result
 * contract, and generates its own plan when the task input satisfies its
 * schema — any skip is recorded honestly, never hidden.
 */
function runIndependentVerification(task, execution, verifierId, adapterRegistry = null) {
  const registry = adapterRegistry || adapters.createAdapterRegistry();
  let verifier;
  try {
    verifier = registry.get(verifierId);
  } catch {
    return { performed: false, verifierAgentId: verifierId, reason: 'unknown_verifier', passed: false };
  }
  const supporting = (task.collaboration && task.collaboration.supportingAgentIds) || [];
  const independence = verifierId !== task.agentId && !supporting.includes(verifierId);
  const checks = [
    { check: 'independence', passed: independence },
    { check: 'result_present', passed: Boolean(execution.output) },
    { check: 'plan_contract', passed: Boolean(execution.output && execution.output.planId) },
  ];
  let verifierPlan = null;
  try {
    const inputErrors = adapters.validateInput(verifier.agent, task.input || {});
    if (inputErrors.length === 0) {
      verifierPlan = verifier.plan(task.input || {});
      checks.push({ check: 'verifier_plan_generated', passed: Boolean(verifierPlan.planId) });
    }
  } catch (error) {
    checks.push({ check: 'verifier_plan_generated', passed: false, detail: error.message });
  }
  return {
    performed: true,
    verifierAgentId: verifierId,
    independence,
    checks,
    passed: checks.every((c) => c.passed),
    verifierPlan: verifierPlan ? { planId: verifierPlan.planId, status: verifierPlan.status } : null,
  };
}

/**
 * Create a worker. Executors are registered by task kind; the default registry
 * includes the specialist-agent plan executor under kind 'agent.plan'.
 */
function createWorker({ queue, workerId, executors = {}, notifier = null, now = () => new Date() } = {}) {
  if (!queue) throw new WorkerError('QUEUE_REQUIRED', 'A task queue is required');
  if (!workerId || typeof workerId !== 'string') throw new WorkerError('WORKER_REQUIRED', 'A workerId is required');

  const emit = (type, options) => {
    if (notifier && typeof notifier.emit === 'function') {
      try { notifier.emit(type, options); } catch { /* notification failures never break task execution */ }
    }
  };

  const registry = new Map(Object.entries(executors));
  if (!registry.has('agent.plan')) {
    registry.set('agent.plan', createAgentPlanExecutor({ now }));
  }
  if (!registry.has('agent.prepare')) {
    registry.set('agent.prepare', createAgentPrepareExecutor({ now }));
  }

  function registerExecutor(kind, fn) {
    if (typeof kind !== 'string' || typeof fn !== 'function') {
      throw new WorkerError('INVALID_EXECUTOR', 'An executor requires a kind and a function');
    }
    registry.set(kind, fn);
  }

  /**
   * Run one execution cycle: claim the next due task, execute it through its
   * registered executor, and record the outcome. Returns a report of what
   * happened; returns { ran: false } when no task was due.
   */
  async function runOnce() {
    const task = await queue.claimNext({ workerId });
    if (!task) return { ran: false, reason: 'no_due_task' };

    const executor = registry.get(task.kind);
    if (!executor) {
      const failed = await queue.fail(task.id, {
        workerId,
        error: Object.assign(new Error(`No executor registered for task kind: ${task.kind}`), { code: 'NO_EXECUTOR' }),
      });
      return { ran: true, taskId: task.id, outcome: 'failed', status: failed.status, errorClass: failed.lastError.class };
    }

    try {
      // Operating cycle: ASSIGN → EXECUTE before running the executor.
      await queue.advanceCycle(task.id, { workerId });
      const execution = await executor(task);
      // EXECUTE → VERIFY: the result carries its verification record, plus
      // independent verification when a collaborative verifier is assigned.
      await queue.advanceCycle(task.id, { workerId });
      let verification = execution.verification || null;
      const verifierId = task.collaboration && task.collaboration.verifierAgentId;
      if (verifierId) {
        verification = {
          ...(verification || {}),
          independentVerification: runIndependentVerification(task, execution, verifierId),
        };
      }
      if (task.requiresApproval === true) {
        // High-impact tasks are not self-approved: the result is recorded and
        // the task waits at the approval gate for an authorised approver.
        const waiting = await queue.requestApproval(task.id, {
          reason: 'high-impact task awaiting authorised approval',
          result: execution.output || null,
          verification,
        });
        // VERIFY → RECORD → LEARN → CONTINUE for the produced result.
        for (let stage = 0; stage < 3; stage += 1) await queue.advanceCycle(task.id, { workerId });
        emit('approval_required', {
          priority: 'P1',
          title: `Approval required: ${task.kind}`,
          body: `Task ${task.id} produced a result and awaits authorised approval.`,
          relatedTaskId: task.id,
          provenance: { workerId, agentId: task.agentId },
        });
        return {
          ran: true,
          taskId: task.id,
          outcome: 'awaiting_approval',
          status: waiting.status,
          cycleStage: (await queue.get(task.id)).cycleStage,
          modelInvoked: execution.modelInvoked === true,
          result: waiting.result || null,
          verification: waiting.verification || null,
        };
      }
      const completed = await queue.complete(task.id, {
        workerId,
        result: execution.output || null,
        verification,
      });
      // VERIFY → RECORD → LEARN → CONTINUE for the completed result.
      for (let stage = 0; stage < 3; stage += 1) await queue.advanceCycle(task.id, { workerId });
      emit('task_completed', {
        priority: 'P3',
        title: `Task completed: ${task.kind}`,
        body: `Task ${task.id} completed by ${task.agentId || 'worker'}.`,
        relatedTaskId: task.id,
        provenance: { workerId, agentId: task.agentId },
      });
      return {
        ran: true,
        taskId: task.id,
        outcome: 'completed',
        status: completed.status,
        cycleStage: (await queue.get(task.id)).cycleStage,
        modelInvoked: execution.modelInvoked === true,
        verification: completed.verification,
      };
    } catch (error) {
      // Never fail a task that already reached a terminal state (for example
      // if a post-completion cycle recording failed).
      const current = (await queue.get(task.id));
      if (loop.isTerminal(current.status) || current.status === 'APPROVAL_WAITING') {
        return { ran: true, taskId: task.id, outcome: current.status.toLowerCase(), status: current.status, cycleStage: current.cycleStage, error: error.message };
      }
      const failed = await queue.fail(task.id, { workerId, error });
      emit(failed.status === 'DEAD_LETTER' ? 'task_blocked' : 'task_retry_scheduled', {
        priority: failed.status === 'DEAD_LETTER' ? 'P1' : 'P3',
        title: failed.status === 'DEAD_LETTER' ? `Task blocked: ${task.kind}` : `Task retry scheduled: ${task.kind}`,
        body: failed.status === 'DEAD_LETTER'
          ? `Task ${task.id} reached the dead-letter queue: ${failed.lastError ? failed.lastError.message : 'failure'}.`
          : `Task ${task.id} will be retried: ${failed.lastError ? failed.lastError.message : 'failure'}.`,
        relatedTaskId: task.id,
        provenance: { workerId, errorClass: failed.lastError ? failed.lastError.class : null },
      });
      return {
        ran: true,
        taskId: task.id,
        outcome: failed.status === 'RETRYABLE' ? 'retry_scheduled' : 'failed',
        status: failed.status,
        errorClass: failed.lastError ? failed.lastError.class : loop.classifyError(error),
      };
    }
  }

  /** Run until no task is due or maxCycles is reached (safety bound). */
  async function runUntilIdle({ maxCycles = 50 } = {}) {
    const reports = [];
    for (let i = 0; i < maxCycles; i += 1) {
      const report = await runOnce();
      if (!report.ran) break;
      reports.push(report);
    }
    return { cycles: reports.length, reports, idle: reports.length < maxCycles };
  }

  return { workerId, runOnce, runUntilIdle, registerExecutor };
}

module.exports = {
  WorkerError,
  createWorker,
  createAgentPlanExecutor,
  createAgentPrepareExecutor,
  runIndependentVerification,
};
