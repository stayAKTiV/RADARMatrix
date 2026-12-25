/**
 * RADARMatrix D1 Continuous Operations Store (directive: Phase G)
 *
 * Durable, idempotent scheduled health checks and incident history.
 *
 * Design rules (do not relax):
 *   1. Every scheduled job is idempotent: a health-check run is keyed by a
 *      deterministic slot id, so a retry or duplicate trigger returns the
 *      existing run and does not duplicate alerts or incidents.
 *   2. Every scheduled job is observable: each run is persisted with its
 *      status, alert count and unknown metrics.
 *   3. Missing metrics are reported as UNKNOWN, never assumed healthy.
 *   4. Incidents are append-only history: opened on CRITICAL, acknowledged
 *      and resolved by an authorised actor, never deleted.
 */

import { D1StoreError, type D1Binding } from "./d1-event-store.ts";
import { createD1OperationsStore } from "./d1-operations.ts";
import { createD1TaskQueue } from "./d1-task-queue.ts";
import { evaluateOperationalHealth, healthCheckRunId, shouldOpenIncident } from "../continuous-ops.cjs";

export function createD1ContinuousOps(
  db: D1Binding,
  {
    now = () => new Date(),
    authorizer = null,
    providerLifecycle = null,
    integrationSummary = null,
    thresholds = {},
  }: {
    now?: () => Date;
    authorizer?: ((context: { actorId: string; action: string; authorization: unknown }) => Promise<boolean> | boolean) | null;
    providerLifecycle?: (() => Promise<any> | any) | null;
    integrationSummary?: (() => Promise<any> | any) | null;
    thresholds?: Record<string, unknown>;
  } = {},
) {
  async function all(sql: string, ...values: unknown[]): Promise<Record<string, any>[]> {
    const result = await db.prepare(sql).bind(...values).all();
    return result.results as Record<string, any>[];
  }
  async function first(sql: string, ...values: unknown[]): Promise<Record<string, any> | null> {
    return db.prepare(sql).bind(...values).first();
  }
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await db.prepare(sql).bind(...values).run();
  }

  const operations = createD1OperationsStore(db, { now, authorizer });
  const taskQueue = createD1TaskQueue(db, { now, controls: operations.controls });

  const runs = {
    async get(runId: string) {
      const row = await first("SELECT * FROM health_check_runs WHERE run_id = ?", runId);
      if (!row) return null;
      return {
        runId: row.run_id,
        status: row.status,
        alertsCount: row.alerts_count,
        unknownMetrics: JSON.parse(row.unknown_metrics_json || "[]"),
        details: JSON.parse(row.details_json || "{}"),
        startedAt: row.started_at,
        completedAt: row.completed_at,
      };
    },
    async list() {
      const rows = await all("SELECT * FROM health_check_runs ORDER BY completed_at");
      return rows.map((row) => ({
        runId: row.run_id,
        status: row.status,
        alertsCount: row.alerts_count,
        unknownMetrics: JSON.parse(row.unknown_metrics_json || "[]"),
        details: JSON.parse(row.details_json || "{}"),
        startedAt: row.started_at,
        completedAt: row.completed_at,
      }));
    },
  };

  const incidents = {
    async open({ severity, category, title, details = {} }: { severity: string; category: string; title: string; details?: Record<string, unknown> }) {
      if (!["INFO", "WARNING", "CRITICAL"].includes(severity)) throw new D1StoreError("INVALID_SEVERITY", `Unknown incident severity: ${severity}`);
      if (!category || !title) throw new D1StoreError("INVALID_INCIDENT", "category and title are required");
      const incidentId = `inc_${crypto.randomUUID()}`;
      const timestamp = now().toISOString();
      await run(
        "INSERT INTO operational_incidents (incident_id, severity, category, title, details_json, status, opened_at, updated_at) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?)",
        incidentId, severity, category, title, JSON.stringify(details), timestamp, timestamp,
      );
      return { incidentId, severity, category, title, status: "OPEN", openedAt: timestamp };
    },
    async list({ status = null }: { status?: string | null } = {}) {
      const rows = status
        ? await all("SELECT * FROM operational_incidents WHERE status = ? ORDER BY opened_at", status)
        : await all("SELECT * FROM operational_incidents ORDER BY opened_at");
      return rows.map((row) => ({
        incidentId: row.incident_id,
        severity: row.severity,
        category: row.category,
        title: row.title,
        details: JSON.parse(row.details_json || "{}"),
        status: row.status,
        openedAt: row.opened_at,
        updatedAt: row.updated_at,
        resolvedAt: row.resolved_at,
        resolvedBy: row.resolved_by,
      }));
    },
    async resolve(incidentId: string, { actorId, authorization }: { actorId: string; authorization: unknown }) {
      if (!actorId || typeof actorId !== "string") throw new D1StoreError("ACTOR_REQUIRED", "An actorId is required to resolve an incident");
      let allowed = false;
      if (typeof authorizer === "function") allowed = await authorizer({ actorId, action: "incident_resolve", authorization });
      if (!allowed) throw new D1StoreError("UNAUTHORIZED", "Founder authorization required to resolve an incident");
      const timestamp = now().toISOString();
      await run(
        "UPDATE operational_incidents SET status = 'RESOLVED', resolved_at = ?, resolved_by = ?, updated_at = ? WHERE incident_id = ?",
        timestamp, actorId, timestamp, incidentId,
      );
      return { incidentId, status: "RESOLVED", resolvedAt: timestamp, resolvedBy: actorId };
    },
  };

  /**
   * Run one scheduled health check. Idempotent per slot: if the run for this
   * slot already exists it is returned unchanged (no duplicate alerts or
   * incidents).
   */
  async function runHealthCheck({ slot = null }: { slot?: string | null } = {}) {
    const runId = healthCheckRunId(slot, now);
    const existing = await runs.get(runId);
    if (existing) return { ...existing, idempotentReplay: true };

    const startedAt = now().toISOString();
    const queueSummary = await taskQueue.summary();
    const heartbeats = await operations.heartbeats.list();
    const staleTasks = (await taskQueue.list({ status: "RUNNING" })).filter((task: any) => {
      const expires = task.lease?.expiresAt;
      return expires && new Date(expires).getTime() <= now().getTime();
    });
    const processingPaused = await operations.controls.isProcessingPaused();
    const providers = typeof providerLifecycle === "function" ? await providerLifecycle() : providerLifecycle;
    const integrations = typeof integrationSummary === "function" ? await integrationSummary() : integrationSummary;

    const evaluation = evaluateOperationalHealth({
      queueSummary,
      heartbeats,
      providerLifecycle: providers,
      integrationSummary: integrations,
      processingPaused,
      staleTasks,
      thresholds,
      now,
    });

    // Record alerts (append-only) and open an incident on CRITICAL.
    for (const alert of evaluation.alerts) {
      await operations.alerts.record({
        severity: alert.severity,
        category: alert.category,
        message: alert.message,
        metrics: { metric: alert.metric, value: alert.value },
        threshold: { threshold: alert.threshold },
      });
    }
    let incident = null;
    if (shouldOpenIncident(evaluation)) {
      incident = await incidents.open({
        severity: "CRITICAL",
        category: "health_check",
        title: `Health check ${runId} reported CRITICAL`,
        details: { alerts: evaluation.alerts, metrics: evaluation.metrics },
      });
    }

    const completedAt = now().toISOString();
    await run(
      "INSERT INTO health_check_runs (run_id, status, alerts_count, unknown_metrics_json, details_json, started_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      runId, evaluation.status, evaluation.alerts.length, JSON.stringify(evaluation.unknownMetrics),
      JSON.stringify({ metrics: evaluation.metrics, incidentId: incident?.incidentId || null }), startedAt, completedAt,
    );

    return {
      runId,
      status: evaluation.status,
      alertsCount: evaluation.alerts.length,
      unknownMetrics: evaluation.unknownMetrics,
      details: { metrics: evaluation.metrics, incidentId: incident?.incidentId || null },
      startedAt,
      completedAt,
      idempotentReplay: false,
    };
  }

  return { runs, incidents, runHealthCheck, operations, taskQueue };
}
