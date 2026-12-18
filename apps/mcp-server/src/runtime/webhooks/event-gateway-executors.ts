/**
 * RADARMatrix Event Gateway — executor wiring.
 *
 * The Cloudflare consumer executes tasks through the EXISTING worker.cjs
 * runtime, which dispatches each task kind to a registered executor.
 *
 * Default (wired after Phase F review): the deterministic agent-plan
 * executor backed by bundled registries — verified inside real Workerd
 * (see docs/event-gateway-worker-compatibility.md). It produces plans with
 * modelInvoked:false and performs no side effects; high-impact tasks still
 * wait at the founder approval gate.
 *
 * Fail-closed behavior is preserved: if "agent.plan" is removed or no
 * executor is registered for a task kind, the worker records an honest
 * NO_EXECUTOR_CONFIGURED failure (PERMANENT → dead-letter, never retried
 * blindly) instead of executing an unreviewed path.
 */

import { createBundledAgentPlanExecutor } from "./event-gateway-executor.ts";

export const registeredExecutors: Record<string, (task: any) => Promise<unknown>> = {
  "agent.plan": createBundledAgentPlanExecutor(),
};
