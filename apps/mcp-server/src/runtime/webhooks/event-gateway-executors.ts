/**
 * RADARMatrix Event Gateway — executor wiring (directive: event-driven
 * automation, Phase B).
 *
 * OWNER WIRING POINT. The Cloudflare consumer executes tasks through the
 * EXISTING worker.cjs runtime, which dispatches each task kind to a
 * registered executor. Register real executors here when deploying:
 *
 *   import { createAgentPlanExecutor } from "../worker.cjs";
 *   export const registeredExecutors = {
 *     "agent.plan": createAgentPlanExecutor({ adapterRegistry: bundledRegistry }),
 *   };
 *
 * Default: NO executor is wired. Tasks then fail honestly with
 * NO_EXECUTOR_CONFIGURED (a PERMANENT error class → dead-letter, never
 * retried blindly) instead of being executed by an unreviewed path. This is
 * fail-closed by design; EVENT_GATEWAY_ENABLED stays "false" until executors
 * are wired and reviewed.
 */

export const registeredExecutors: Record<string, (task: any) => Promise<unknown>> = {};
