/**
 * RADARMatrix D1 Event Store (directive: event-driven automation, Phase B)
 *
 * Asynchronous D1-backed persistence adapters for the webhook event
 * subsystem. They implement the SAME interfaces as the file-backed stores
 * (webhook-inbox.cjs, webhook-idempotency.cjs, webhook-audit.cjs) so the
 * existing gateway orchestration runs unchanged against either backend:
 *
 *   - inbox:         durable event ledger with append-only status history
 *   - idempotency:   durable deduplication (unique idempotency keys)
 *   - audit:         hash-chained append-only security audit
 *   - deliveryAttempts: queue dispatch/ack/retry tracking per event
 *
 * Design rules (do not relax):
 *   1. D1 is the durable source of truth; every acknowledged write is persisted.
 *   2. Sensitive payloads are never stored — only payload references/summaries.
 *   3. Audit and task history tables are append-only (enforced by triggers).
 *   4. Deduplication relies on UNIQUE constraints, never on check-then-insert.
 */

import auditModule from "./webhook-audit.cjs";

const { sanitize } = auditModule;

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
}

export interface D1Binding {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
  exec(sql: string): Promise<unknown>;
}

export class D1StoreError extends Error {
  code: string;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "D1StoreError";
    this.code = code;
    Object.assign(this, details);
  }
}

const GENESIS = "0".repeat(64);

function isUniqueConstraint(error: unknown): boolean {
  return String((error as Error)?.message || error).includes("UNIQUE constraint failed");
}

/** Map a normalized event to its webhook_events row. */
function eventToRow(event: Record<string, any>, timestamp: string) {
  const statusHistory = event.statusHistory || [{ status: "RECORDED", at: timestamp }];
  return {
    event_id: event.eventId,
    provider: event.sourceProvider,
    delivery_id: event.deliveryId || null,
    event_type: event.eventType,
    category: event.category || null,
    workspace_id: event.workspaceId || null,
    project_id: event.projectId || null,
    source_account_id: event.sourceAccountId || null,
    correlation_id: event.correlationId,
    idempotency_key: event.idempotencyKey,
    priority: event.priority,
    occurred_at: event.occurredAt,
    received_at: event.receivedAt,
    verification_status: event.verificationStatus,
    processing_status: event.processingStatus,
    status: event.status || "RECORDED",
    requires_approval: event.requiresApproval === true ? 1 : 0,
    payload_reference_json: JSON.stringify(event.payloadReference || {}),
    payload_summary_json: event.payloadSummary ? JSON.stringify(event.payloadSummary) : null,
    status_history_json: JSON.stringify(statusHistory),
    created_at: timestamp,
    updated_at: timestamp,
  };
}

/** Map a webhook_events row back to the normalized event contract. */
function rowToEvent(row: Record<string, any>) {
  return {
    eventId: row.event_id,
    sourceProvider: row.provider,
    deliveryId: row.delivery_id,
    eventType: row.event_type,
    category: row.category,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    sourceAccountId: row.source_account_id,
    correlationId: row.correlation_id,
    idempotencyKey: row.idempotency_key,
    priority: row.priority,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    verificationStatus: row.verification_status,
    processingStatus: row.processing_status,
    requiresApproval: row.requires_approval === 1,
    payloadReference: JSON.parse(row.payload_reference_json || "{}"),
    payloadSummary: row.payload_summary_json ? JSON.parse(row.payload_summary_json) : null,
    status: row.status,
    statusHistory: JSON.parse(row.status_history_json || "[]"),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createD1EventStore(
  db: D1Binding,
  { now = () => new Date() }: { now?: () => Date } = {},
) {
  async function all<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T[]> {
    const result = await db.prepare(sql).bind(...values).all<T>();
    return result.results;
  }
  async function first<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T | null> {
    return db.prepare(sql).bind(...values).first<T>();
  }
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await db.prepare(sql).bind(...values).run();
  }

  const inbox = {
    async record(event: Record<string, any>) {
      const timestamp = now().toISOString();
      const stored = { ...event, status: "RECORDED", statusHistory: [{ status: "RECORDED", at: timestamp }] };
      const row = eventToRow(stored, timestamp);
      try {
        await run(
          `INSERT INTO webhook_events (
            event_id, provider, delivery_id, event_type, category, workspace_id, project_id,
            source_account_id, correlation_id, idempotency_key, priority, occurred_at, received_at,
            verification_status, processing_status, status, requires_approval, payload_reference_json,
            payload_summary_json, status_history_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.event_id, row.provider, row.delivery_id, row.event_type, row.category, row.workspace_id,
          row.project_id, row.source_account_id, row.correlation_id, row.idempotency_key, row.priority,
          row.occurred_at, row.received_at, row.verification_status, row.processing_status, row.status,
          row.requires_approval, row.payload_reference_json, row.payload_summary_json,
          row.status_history_json, row.created_at, row.updated_at,
        );
      } catch (error) {
        if (isUniqueConstraint(error)) {
          throw new D1StoreError("DUPLICATE_EVENT", `Event already recorded: ${event.eventId}`, { eventId: event.eventId });
        }
        throw error;
      }
      return { ...stored };
    },

    async advanceStatus(eventId: string, status: string, { note = null }: { note?: string | null } = {}) {
      const row = await first("SELECT * FROM webhook_events WHERE event_id = ?", eventId);
      if (!row) throw new D1StoreError("EVENT_NOT_FOUND", `No event: ${eventId}`, { eventId });
      const history = JSON.parse((row as any).status_history_json || "[]");
      history.push({ status, at: now().toISOString(), ...(note ? { note } : {}) });
      const timestamp = now().toISOString();
      await run(
        "UPDATE webhook_events SET status = ?, status_history_json = ?, updated_at = ? WHERE event_id = ?",
        status, JSON.stringify(history), timestamp, eventId,
      );
      return { ...rowToEvent({ ...(row as any), status, status_history_json: JSON.stringify(history), updated_at: timestamp }) };
    },

    async get(eventId: string) {
      const row = await first("SELECT * FROM webhook_events WHERE event_id = ?", eventId);
      if (!row) throw new D1StoreError("EVENT_NOT_FOUND", `No event: ${eventId}`, { eventId });
      return rowToEvent(row);
    },

    async list({ status = null, provider = null, processingStatus = null }: { status?: string | null; provider?: string | null; processingStatus?: string | null } = {}) {
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (status) { clauses.push("status = ?"); values.push(status); }
      if (provider) { clauses.push("provider = ?"); values.push(provider); }
      if (processingStatus) { clauses.push("processing_status = ?"); values.push(processingStatus); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = await all(`SELECT * FROM webhook_events ${where} ORDER BY received_at`, ...values);
      return rows.map((row) => rowToEvent(row));
    },

    async reviewQueue() {
      return this.list({ status: "REVIEW" });
    },

    async summary() {
      const rows = await all<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM webhook_events GROUP BY status");
      const byStatus: Record<string, number> = {};
      let total = 0;
      for (const row of rows) {
        byStatus[row.status] = Number(row.count);
        total += Number(row.count);
      }
      return { total, byStatus };
    },
  };

  const idempotency = {
    /** Claim an idempotency key. Unique-constraint based; race-safe. */
    async claim({ provider, deliveryId = null, idempotencyKey, eventId = null }: { provider: string; deliveryId?: string | null; idempotencyKey?: string | null; eventId?: string | null }) {
      const key = idempotencyKey || (deliveryId ? `${provider}:${deliveryId}` : null);
      if (!key) throw new D1StoreError("MISSING_KEY", "An idempotency key or delivery ID is required");
      try {
        await run(
          "INSERT INTO webhook_idempotency_keys (idempotency_key, provider, delivery_id, event_id, first_seen_at) VALUES (?, ?, ?, ?, ?)",
          key, provider, deliveryId, eventId, now().toISOString(),
        );
        return { duplicate: false, key };
      } catch (error) {
        if (!isUniqueConstraint(error)) throw error;
        const existing = await first("SELECT * FROM webhook_idempotency_keys WHERE idempotency_key = ?", key);
        return {
          duplicate: true,
          key,
          firstSeenAt: (existing as any)?.first_seen_at || null,
          eventId: (existing as any)?.event_id || null,
        };
      }
    },

    async inspect({ provider, deliveryId = null, idempotencyKey = null }: { provider: string; deliveryId?: string | null; idempotencyKey?: string | null }) {
      const key = idempotencyKey || (deliveryId ? `${provider}:${deliveryId}` : null);
      if (!key) return { duplicate: false, key: null };
      const existing = await first("SELECT * FROM webhook_idempotency_keys WHERE idempotency_key = ?", key);
      return existing
        ? { duplicate: true, key, firstSeenAt: (existing as any).first_seen_at, eventId: (existing as any).event_id }
        : { duplicate: false, key };
    },

    async summary() {
      const row = await first<{ count: number }>("SELECT COUNT(*) AS count FROM webhook_idempotency_keys");
      return { trackedKeys: Number(row?.count || 0) };
    },
  };

  const audit = {
    async lastHash(): Promise<string> {
      const row = await first<{ hash: string }>("SELECT hash FROM webhook_audit_events ORDER BY rowid DESC LIMIT 1");
      return row?.hash || GENESIS;
    },

    async record(event: { eventType: string; provider?: string | null; eventId?: string | null; actorId?: string | null; outcome?: string | null; details?: Record<string, unknown> }) {
      if (!event || !event.eventType) throw new D1StoreError("INVALID_EVENT", "An audit eventType is required");
      const { eventType, provider = null, eventId = null, actorId = null, outcome = null, details = {} } = event;
      const body = sanitize({ eventType, provider, eventId, actorId, outcome, details, at: now().toISOString() });
      const prev = await this.lastHash();
      const hash = await sha256Hex(JSON.stringify({ ...body, prev }));
      const auditId = `audit_${crypto.randomUUID()}`;
      await run(
        `INSERT INTO webhook_audit_events (audit_id, event_type, provider, event_id, actor_id, outcome, details_json, prev_hash, hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        auditId, body.eventType, body.provider, body.eventId, body.actorId, body.outcome,
        JSON.stringify(body.details || {}), prev, hash, body.at,
      );
      return { ...body, audit_id: auditId, prev, hash };
    },

    async verify() {
      const rows = await all("SELECT * FROM webhook_audit_events ORDER BY rowid");
      let prev = GENESIS;
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i] as any;
        if (row.prev_hash !== prev) return { intact: false, brokenAt: i, reason: "prev hash mismatch" };
        const body = {
          eventType: row.event_type, provider: row.provider, eventId: row.event_id, actorId: row.actor_id,
          outcome: row.outcome, details: JSON.parse(row.details_json || "{}"), at: row.created_at,
        };
        const expected = await sha256Hex(JSON.stringify({ ...body, prev: row.prev_hash }));
        if (expected !== row.hash) return { intact: false, brokenAt: i, reason: "record hash mismatch" };
        prev = row.hash;
      }
      return { intact: true, records: rows.length };
    },

    async list() {
      return all("SELECT * FROM webhook_audit_events ORDER BY rowid");
    },
  };

  const deliveryAttempts = {
    async record({ eventId, taskId = null, kind, status, detail = null }: { eventId: string; taskId?: string | null; kind: string; status: string; detail?: string | null }) {
      const attemptId = `attempt_${crypto.randomUUID()}`;
      await run(
        "INSERT INTO webhook_delivery_attempts (attempt_id, event_id, task_id, kind, status, detail, attempted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        attemptId, eventId, taskId, kind, status, detail, now().toISOString(),
      );
      return { attemptId };
    },

    async list({ eventId = null }: { eventId?: string | null } = {}) {
      if (eventId) return all("SELECT * FROM webhook_delivery_attempts WHERE event_id = ? ORDER BY attempted_at", eventId);
      return all("SELECT * FROM webhook_delivery_attempts ORDER BY attempted_at");
    },
  };

  return { inbox, idempotency, audit, deliveryAttempts };
}

/**
 * Shared durable webhook rate limiter (directive: distributed protection).
 *
 * Fixed-window counter persisted in D1 so every Worker isolate enforces the
 * same per-provider/per-issuer limit. The increment is a single atomic
 * UPSERT; a store failure throws (the policy layer fails closed, never open).
 */
export function createD1RateLimiter(db: D1Binding, { now = () => new Date() }: { now?: () => Date } = {}) {
  return {
    async consume({ key, windowMs, maxRequests, nowMs }: { key: string; windowMs: number; maxRequests: number; nowMs?: number }) {
      const at = typeof nowMs === "number" ? nowMs : now().getTime();
      const windowStart = Math.floor(at / windowMs) * windowMs;
      const timestamp = new Date(at).toISOString();
      await db.prepare(
        `INSERT INTO webhook_rate_limits (bucket_key, window_start_ms, count, updated_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(bucket_key, window_start_ms)
         DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`,
      ).bind(key, windowStart, timestamp).run();
      const row = await db.prepare(
        "SELECT count FROM webhook_rate_limits WHERE bucket_key = ? AND window_start_ms = ?",
      ).bind(key, windowStart).first<{ count: number }>();
      const count = Number(row?.count || 0);
      return { allowed: count <= maxRequests, count, windowStart, maxRequests };
    },
  };
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
