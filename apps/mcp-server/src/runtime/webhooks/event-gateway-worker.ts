/**
 * RADARMatrix Event Gateway Worker (directive: event-driven automation,
 * Phase B).
 *
 * One Worker entry point with three handlers:
 *   - fetch:     webhook ingress (POST /webhooks/:provider) + /healthz.
 *                Verification, normalization, policy, deduplication and
 *                durable recording run through the EXISTING webhook gateway
 *                orchestration with D1-backed stores injected.
 *   - queue:     agent-dispatch queue consumer. Queue messages are triggers;
 *                the D1 agent_tasks table is the durable source of truth.
 *                Due tasks execute through the EXISTING worker.cjs runtime.
 *   - scheduled: Cloudflare cron maintenance — expired-lease recovery, due
 *                schedule dispatch and due-task processing. No in-memory
 *                setInterval is used as a production scheduler.
 *
 * Fail-closed: EVENT_GATEWAY_ENABLED must be "true" (owner-set after
 * provisioning) before ingress or consumers act. Executor wiring lives in
 * event-gateway-executors.ts and defaults to none (honest dead-letter).
 *
 * The durable-execution Worker (governed consequential execution) is a
 * SEPARATE system and is not modified or reused here.
 */

import { createWebhookGateway } from "./webhook-gateway.cjs";
import loopEngine from "../agent-loop-engine.cjs";
import { createWorker } from "../worker.cjs";
import { deriveOperationalMode } from "../agent-heartbeat.cjs";
import { createD1EventStore, type D1Binding } from "./d1-event-store.ts";
import { createD1TaskQueue } from "./d1-task-queue.ts";
import { createD1Scheduler } from "./d1-scheduler.ts";
import { createD1OperationsStore } from "./d1-operations.ts";
import { registeredExecutors } from "./event-gateway-executors.ts";
import { configureBundledRouting, bundledRegistryContext } from "./event-gateway-executor.ts";

interface QueueBinding {
  send(body: unknown, options?: { contentType?: "json" | "text" | "bytes" | "v8" }): Promise<void>;
}

export interface EventGatewayEnv {
  readonly EVENT_DB: D1Binding;
  readonly EVENT_QUEUE?: QueueBinding;
  readonly EVENT_GATEWAY_ENABLED?: string;
  readonly GITHUB_WEBHOOK_SECRET?: string;
  readonly GENERIC_WEBHOOK_SECRET?: string;
  readonly TELEGRAM_WEBHOOK_SECRET?: string;
  readonly DISCORD_PUBLIC_KEY?: string;
}

interface GatewayRuntime {
  gateway: any;
  taskQueue: any;
  scheduler: any;
  operations: ReturnType<typeof createD1OperationsStore>;
}

let runtimeCache: { key: string; db: D1Binding; runtime: GatewayRuntime } | null = null;

function providerConfigsFromEnv(env: EventGatewayEnv): Record<string, { secret?: string; publicKey?: string }> {
  const configs: Record<string, { secret?: string; publicKey?: string }> = {};
  if (env.GITHUB_WEBHOOK_SECRET) configs.github = { secret: env.GITHUB_WEBHOOK_SECRET };
  if (env.GENERIC_WEBHOOK_SECRET) configs.generic = { secret: env.GENERIC_WEBHOOK_SECRET };
  if (env.TELEGRAM_WEBHOOK_SECRET) configs.telegram = { secret: env.TELEGRAM_WEBHOOK_SECRET };
  if (env.DISCORD_PUBLIC_KEY) configs.discord = { publicKey: env.DISCORD_PUBLIC_KEY };
  return configs;
}

function getRuntime(env: EventGatewayEnv): GatewayRuntime {
  // Trusted composition root: configure routing with the bundled registry so
  // the Worker never touches node:fs at runtime (cold start included).
  configureBundledRouting();
  const configs = providerConfigsFromEnv(env);
  const key = JSON.stringify(Object.keys(configs).sort());
  if (runtimeCache && runtimeCache.key === key && runtimeCache.db === env.EVENT_DB) return runtimeCache.runtime;
  const stores = createD1EventStore(env.EVENT_DB);
  const operations = createD1OperationsStore(env.EVENT_DB, { audit: stores.audit });
  const taskQueue = createD1TaskQueue(env.EVENT_DB, { controls: operations.controls });
  const scheduler = createD1Scheduler(env.EVENT_DB);
  const gateway = createWebhookGateway({
    inbox: stores.inbox,
    idempotency: stores.idempotency,
    audit: stores.audit,
    taskQueue,
    controls: operations.controls,
    providerConfigs: configs,
  });
  runtimeCache = { key, db: env.EVENT_DB, runtime: { gateway, taskQueue, scheduler, operations } };
  return runtimeCache.runtime;
}

/** Honest fail-closed executor used when no executor is wired. Exported for
 * fail-closed regression tests. */
export function unconfiguredExecutor(): Promise<never> {
  // Deliberately no task id in the message: error classification scans the
  // message, and random ids can contain digit sequences that resemble error
  // codes (503/500/401/...), which would misclassify this PERMANENT failure
  // as transient. The id stays in the task record, not the message.
  const error = new Error(
    "No executor wired for task kind 'agent.plan': register executors in event-gateway-executors.ts before enabling processing",
  ) as Error & { code: string };
  error.code = "NO_EXECUTOR_CONFIGURED";
  return Promise.reject(error);
}

function createConsumingWorker(env: EventGatewayEnv, workerId: string) {
  const { taskQueue } = getRuntime(env);
  const executors: Record<string, (task: any) => Promise<unknown>> = { ...registeredExecutors };
  if (!executors["agent.plan"]) executors["agent.plan"] = unconfiguredExecutor;
  return createWorker({ queue: taskQueue, workerId, executors });
}

function isEnabled(env: EventGatewayEnv): boolean {
  return env.EVENT_GATEWAY_ENABLED === "true";
}

async function fetchHandler(request: Request, env: EventGatewayEnv): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/healthz") {
    return Response.json(
      { ok: true, eventGateway: isEnabled(env) ? "enabled" : "disabled" },
      { headers: { "cache-control": "no-store" } },
    );
  }
  const match = /^\/webhooks\/([a-z0-9-]+)$/.exec(url.pathname);
  if (request.method === "POST" && match) {
    if (!isEnabled(env)) {
      return Response.json(
        { success: false, error: { code: "GATEWAY_DISABLED", message: "Event gateway is not enabled", status: 503 } },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    const rawBody = Buffer.from(await request.arrayBuffer());
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    const { gateway } = getRuntime(env);
    const result = await gateway.handleRequest({
      provider: match[1],
      method: request.method,
      headers,
      rawBody,
      context: bundledRegistryContext(),
    });
    const eventId = typeof result.body?.eventId === "string" ? result.body.eventId : null;
    if (eventId && (result.body?.taskId || result.body?.duplicate === true)) {
      try {
        if (!env.EVENT_QUEUE) throw new Error("Event Gateway queue binding is not configured");
        const { taskQueue } = getRuntime(env);
        const taskId = result.body.taskId || await taskQueue.getTaskIdForEvent(eventId);
        if (taskId) await env.EVENT_QUEUE.send({ taskId, eventId }, { contentType: "json" });
        else if (result.body.taskId) throw new Error("Durable task could not be found for queue dispatch");
      } catch {
        // The task already exists durably in D1. Return a retryable response so
        // providers can redeliver; duplicate deliveries re-signal that same
        // task. Never turn queue transport into task-state authority.
        return Response.json(
          { success: false, error: { code: "QUEUE_DISPATCH_UNAVAILABLE", message: "Durable task recorded; queue dispatch will be retried", status: 503 } },
          { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } },
        );
      }
    }
    return Response.json(result.body, { status: result.status, headers: { "cache-control": "no-store" } });
  }
  return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
}

interface QueueMessage {
  id: string;
  body: unknown;
  retry?: (options?: { delaySeconds?: number }) => void;
}

async function queueHandler(batch: { messages: QueueMessage[] }, env: EventGatewayEnv): Promise<void> {
  if (!isEnabled(env) || batch.messages.length === 0) return;
  for (const message of batch.messages) {
    if (!message.body || typeof message.body !== "object" || typeof (message.body as any).taskId !== "string") {
      throw new Error("Invalid Event Gateway queue trigger");
    }
  }
  const { taskQueue, operations } = getRuntime(env);
  // Emergency stop: pause consequential execution (task consumption) while
  // read-only monitoring (fetch /healthz + heartbeats) stays available.
  if (await operations.controls.isProcessingPaused()) {
    await operations.heartbeats.record("event-gateway-consumer", {
      operationalMode: "WAITING_APPROVAL",
      healthStatus: "HEALTHY",
      details: { note: "processing paused by founder emergency stop" },
      integrations: ["d1", "agent-loop"],
    });
    for (const message of batch.messages) message.retry?.({ delaySeconds: 60 });
    return;
  }
  // Queue messages are delivery triggers only; D1 agent_tasks is the
  // durable record. The consumer processes due tasks through the existing
  // worker runtime.
  const worker = createConsumingWorker(env, `consumer-${batch.messages[0].id}`);
  const report = await worker.runUntilIdle({ maxCycles: 20 });
  const summary = await taskQueue.summary();
  const failures = (summary.byStatus.FAILED || 0) + (summary.byStatus.DEAD_LETTER || 0);
  await operations.heartbeats.record("event-gateway-consumer", {
    operationalMode: deriveOperationalMode({ degraded: failures > 0, monitoring: report.cycles === 0 }),
    healthStatus: failures > 0 ? "DEGRADED" : "HEALTHY",
    queueBacklog: summary.byStatus.QUEUED || 0,
    failureCount: failures,
    lastSuccessfulTaskAt: report.reports.some((r: any) => r.outcome === "completed")
      ? new Date().toISOString()
      : null,
    integrations: ["d1", "agent-loop"],
  });
}

async function scheduledHandler(_controller: unknown, env: EventGatewayEnv): Promise<void> {
  if (!isEnabled(env)) return;
  const { taskQueue, scheduler, operations } = getRuntime(env);
  // Emergency stop pauses consequential execution; read-only monitoring
  // (health endpoint + heartbeats) continues and reports the paused state.
  if (await operations.controls.isProcessingPaused()) {
    await operations.heartbeats.record("event-gateway-scheduler", {
      operationalMode: "WAITING_APPROVAL",
      healthStatus: "HEALTHY",
      details: { note: "processing paused by founder emergency stop" },
      integrations: ["d1", "schedules"],
    });
    return;
  }

  // Expired-lease recovery: interrupted tasks return to RETRYABLE.
  await taskQueue.recoverExpiredLeases();

  // Due schedules: next_run_at is advanced by this handler's configured
  // cadence (5 minutes), never by an in-memory timer.
  const nextRunAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const due = await scheduler.claimDueSchedules({ nextRunAt });
  for (const schedule of due) {
    const text = schedule.payload && typeof schedule.payload.text === "string" ? schedule.payload.text : null;
    if (!text) {
      await scheduler.recordScheduleRun(schedule.scheduleId, "SKIPPED_NO_TEXT");
      continue;
    }
    try {
      await loopEngine.submitTaskAsync(taskQueue, { text, input: { request: text }, priority: "P3", ...bundledRegistryContext() });
      await scheduler.recordScheduleRun(schedule.scheduleId, "TASK_ENQUEUED");
    } catch (error) {
      await scheduler.recordScheduleRun(schedule.scheduleId, `FAILED: ${(error as Error).message}`);
    }
  }

  // Process due tasks (including recovered leases and new schedule tasks).
  const worker = createConsumingWorker(env, "scheduled-maintainer");
  await worker.runUntilIdle({ maxCycles: 20 });

  // Scheduled maintenance heartbeat: actual monitoring state.
  const summary = await taskQueue.summary();
  await operations.heartbeats.record("event-gateway-scheduler", {
    operationalMode: deriveOperationalMode({ monitoring: true }),
    healthStatus: "HEALTHY",
    queueBacklog: summary.byStatus.QUEUED || 0,
    integrations: ["d1", "schedules"],
    details: { dueSchedulesClaimed: due.length },
  });
}

export default {
  fetch: fetchHandler,
  queue: queueHandler,
  scheduled: scheduledHandler,
};
