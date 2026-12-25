/**
 * RADARMatrix D1 Operations Store (directive: event-driven automation,
 * Phase D)
 *
 * Asynchronous D1-backed adapters for agent heartbeats, founder controls and
 * system alerts — the same interfaces as the file-backed CJS modules
 * (agent-heartbeat.cjs, founder-controls.cjs) so every Worker isolate shares
 * the same durable operational state.
 *
 * Design rules (do not relax):
 *   1. Heartbeats report ACTUAL state; modes are validated against the
 *      controlled vocabulary.
 *   2. Founder controls are DEFAULT DENY: mutations require an explicit
 *      authorizer and are audited by the caller.
 *   3. System alerts are append-only (enforced by triggers).
 */

import { D1StoreError, type D1Binding } from "./d1-event-store.ts";

export const OPERATIONAL_MODES = ["DISABLED", "IDLE", "MONITORING", "READY", "BUSY", "WAITING_APPROVAL", "DEGRADED", "FAILED"] as const;
export const HEALTH_STATUSES = ["HEALTHY", "DEGRADED", "UNHEALTHY", "UNKNOWN"] as const;

const GLOBAL_PAUSE_KEY = "processing";
const PROVIDER_PAUSE_PREFIX = "provider:";
const SOURCE_DISABLE_PREFIX = "source:";
const REPLAY_PREFIX = "replay:";

function rowToHeartbeat(row: Record<string, any>) {
  return {
    agentId: row.agent_id,
    operationalMode: row.operational_mode,
    healthStatus: row.health_status,
    currentTaskId: row.current_task_id,
    queueBacklog: row.queue_backlog,
    failureCount: row.failure_count,
    lastHeartbeatAt: row.last_heartbeat_at,
    lastSuccessfulTaskAt: row.last_successful_task_at,
    lastModelInvocationAt: row.last_model_invocation_at,
    lastKnowledgeRefreshAt: row.last_knowledge_refresh_at,
    integrations: JSON.parse(row.integrations_json || "[]"),
    details: JSON.parse(row.details_json || "{}"),
    updatedAt: row.updated_at,
  };
}

export function createD1OperationsStore(
  db: D1Binding,
  {
    now = () => new Date(),
    audit = null,
    authorizer = null,
  }: {
    now?: () => Date;
    audit?: { record: (entry: any) => Promise<unknown> | unknown } | null;
    authorizer?: ((context: { actorId: string; action: string; authorization: unknown }) => Promise<boolean> | boolean) | null;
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

  async function recordAudit(entry: Record<string, unknown>): Promise<void> {
    if (!audit) return;
    try { await audit.record(entry); } catch { /* audit failure never masks the outcome */ }
  }

  async function authorize(actorId: string, action: string, authorization: unknown): Promise<void> {
    if (!actorId || typeof actorId !== "string") {
      throw new D1StoreError("ACTOR_REQUIRED", "An actorId is required for founder controls");
    }
    let allowed = false;
    if (typeof authorizer === "function") {
      allowed = await authorizer({ actorId, action, authorization });
    }
    if (!allowed) {
      await recordAudit({ eventType: "founder_control.denied", actorId, outcome: "denied", details: { action } });
      throw new D1StoreError("UNAUTHORIZED", `Founder authorization required for: ${action}`, { action });
    }
  }

  async function mutateControl(key: string, value: unknown, { actorId, action, authorization }: { actorId: string; action: string; authorization: unknown }) {
    await authorize(actorId, action, authorization);
    const timestamp = now().toISOString();
    await run(
      `INSERT INTO system_controls (control_key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(control_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      key, JSON.stringify(value), timestamp, actorId,
    );
    await recordAudit({ eventType: `founder_control.${action}`, actorId, outcome: "applied", details: { key } });
    return { key, value, updatedAt: timestamp, updatedBy: actorId };
  }

  async function readControl(key: string): Promise<any> {
    const row = await first("SELECT value_json FROM system_controls WHERE control_key = ?", key);
    return row ? JSON.parse((row as any).value_json || "null") : null;
  }

  const heartbeats = {
    async record(agentId: string, {
      operationalMode,
      healthStatus = "UNKNOWN",
      currentTaskId = null,
      queueBacklog = 0,
      failureCount = 0,
      lastSuccessfulTaskAt = null,
      lastModelInvocationAt = null,
      lastKnowledgeRefreshAt = null,
      integrations = [],
      details = {},
    }: {
      operationalMode: string; healthStatus?: string; currentTaskId?: string | null; queueBacklog?: number;
      failureCount?: number; lastSuccessfulTaskAt?: string | null; lastModelInvocationAt?: string | null;
      lastKnowledgeRefreshAt?: string | null; integrations?: string[]; details?: Record<string, unknown>;
    }) {
      if (!agentId || typeof agentId !== "string") throw new D1StoreError("AGENT_REQUIRED", "An agentId is required");
      if (!(OPERATIONAL_MODES as readonly string[]).includes(operationalMode)) {
        throw new D1StoreError("INVALID_MODE", `Unknown operational mode: ${operationalMode}`, { operationalMode });
      }
      if (!(HEALTH_STATUSES as readonly string[]).includes(healthStatus)) {
        throw new D1StoreError("INVALID_HEALTH", `Unknown health status: ${healthStatus}`);
      }
      const timestamp = now().toISOString();
      const previous = await first("SELECT * FROM agent_heartbeats WHERE agent_id = ?", agentId);
      await run(
        `INSERT INTO agent_heartbeats (
          agent_id, operational_mode, health_status, current_task_id, queue_backlog, failure_count,
          last_heartbeat_at, last_successful_task_at, last_model_invocation_at, last_knowledge_refresh_at,
          integrations_json, details_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          operational_mode = excluded.operational_mode, health_status = excluded.health_status,
          current_task_id = excluded.current_task_id, queue_backlog = excluded.queue_backlog,
          failure_count = excluded.failure_count, last_heartbeat_at = excluded.last_heartbeat_at,
          last_successful_task_at = excluded.last_successful_task_at,
          last_model_invocation_at = excluded.last_model_invocation_at,
          last_knowledge_refresh_at = excluded.last_knowledge_refresh_at,
          integrations_json = excluded.integrations_json, details_json = excluded.details_json,
          updated_at = excluded.updated_at`,
        agentId, operationalMode, healthStatus, currentTaskId, queueBacklog, failureCount, timestamp,
        lastSuccessfulTaskAt || (previous as any)?.last_successful_task_at || null,
        lastModelInvocationAt || (previous as any)?.last_model_invocation_at || null,
        lastKnowledgeRefreshAt || (previous as any)?.last_knowledge_refresh_at || null,
        JSON.stringify(integrations), JSON.stringify(details), timestamp,
      );
      return heartbeats.get(agentId);
    },

    async get(agentId: string) {
      const row = await first("SELECT * FROM agent_heartbeats WHERE agent_id = ?", agentId);
      if (!row) throw new D1StoreError("HEARTBEAT_NOT_FOUND", `No heartbeat for agent: ${agentId}`, { agentId });
      return rowToHeartbeat(row);
    },

    async list() {
      const rows = await all("SELECT * FROM agent_heartbeats ORDER BY agent_id");
      return rows.map(rowToHeartbeat);
    },

    async summary() {
      const rows = await all("SELECT operational_mode, health_status, COUNT(*) AS count FROM agent_heartbeats GROUP BY operational_mode, health_status");
      const byMode: Record<string, number> = {};
      const byHealth: Record<string, number> = {};
      let total = 0;
      for (const row of rows) {
        const count = Number(row.count);
        byMode[row.operational_mode] = (byMode[row.operational_mode] || 0) + count;
        byHealth[row.health_status] = (byHealth[row.health_status] || 0) + count;
        total += count;
      }
      return { total, byMode, byHealth };
    },
  };

  const controls = {
    emergencyStop: ({ actorId, authorization }: { actorId: string; authorization: unknown }) =>
      mutateControl(GLOBAL_PAUSE_KEY, { paused: true, reason: "emergency_stop" }, { actorId, action: "emergency_stop", authorization }),
    resumeProcessing: ({ actorId, authorization }: { actorId: string; authorization: unknown }) =>
      mutateControl(GLOBAL_PAUSE_KEY, { paused: false }, { actorId, action: "resume", authorization }),
    setProviderPaused: (provider: string, paused: boolean, { actorId, authorization }: { actorId: string; authorization: unknown }) => {
      if (!provider || typeof provider !== "string") throw new D1StoreError("PROVIDER_REQUIRED", "A provider is required");
      return mutateControl(`${PROVIDER_PAUSE_PREFIX}${provider}`, { paused: Boolean(paused) }, { actorId, action: paused ? "provider_pause" : "provider_resume", authorization });
    },
    setSourceDisabled: (source: string, disabled: boolean, { actorId, authorization }: { actorId: string; authorization: unknown }) => {
      if (!source || typeof source !== "string") throw new D1StoreError("SOURCE_REQUIRED", "A source is required");
      return mutateControl(`${SOURCE_DISABLE_PREFIX}${source}`, { disabled: Boolean(disabled) }, { actorId, action: disabled ? "source_disable" : "source_enable", authorization });
    },
    requestReplay: (eventId: string, { actorId, authorization }: { actorId: string; authorization: unknown }) => {
      if (!eventId || typeof eventId !== "string") throw new D1StoreError("EVENT_REQUIRED", "An eventId is required");
      return mutateControl(`${REPLAY_PREFIX}${eventId}`, { requested: true }, { actorId, action: "replay_requested", authorization });
    },
    isProcessingPaused: async () => Boolean((await readControl(GLOBAL_PAUSE_KEY))?.paused),
    isProviderPaused: async (provider: string) => Boolean((await readControl(`${PROVIDER_PAUSE_PREFIX}${provider}`))?.paused),
    isSourceDisabled: async (source: string) => Boolean((await readControl(`${SOURCE_DISABLE_PREFIX}${source}`))?.disabled),
    list: async () => {
      const rows = await all("SELECT * FROM system_controls ORDER BY control_key");
      return rows.map((row) => ({ key: row.control_key, value: JSON.parse(row.value_json || "null"), updatedAt: row.updated_at, updatedBy: row.updated_by }));
    },
  };

  const alerts = {
    async record({ severity, category, message, metrics = {}, threshold = {} }: { severity: string; category: string; message: string; metrics?: Record<string, unknown>; threshold?: Record<string, unknown> }) {
      if (!["INFO", "WARNING", "CRITICAL"].includes(severity)) throw new D1StoreError("INVALID_SEVERITY", `Unknown alert severity: ${severity}`);
      if (!category || !message) throw new D1StoreError("INVALID_ALERT", "category and message are required");
      const alertId = `alert_${crypto.randomUUID()}`;
      await run(
        "INSERT INTO system_alerts (alert_id, severity, category, message, metrics_json, threshold_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        alertId, severity, category, message, JSON.stringify(metrics), JSON.stringify(threshold), now().toISOString(),
      );
      return { alertId, severity, category, message };
    },
    async list() {
      return all("SELECT * FROM system_alerts ORDER BY created_at");
    },
  };

  return { heartbeats, controls, alerts };
}
