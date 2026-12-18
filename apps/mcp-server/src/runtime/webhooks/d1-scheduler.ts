/**
 * RADARMatrix D1 Scheduler Store (directive: event-driven automation, Phase B)
 *
 * Durable storage for recurring agent jobs. The production scheduler is
 * Cloudflare scheduled events — never an in-memory setInterval. This store
 * keeps schedule definitions and next-run state in D1 so any worker can
 * claim due schedules.
 *
 * Honesty note: `expression` is a human-readable description. Execution is
 * driven by next_run_at, which the scheduled handler advances using its own
 * configured cadence — no cron parser is introduced.
 */

import type { D1Binding } from "./d1-event-store.ts";
import { D1StoreError } from "./d1-event-store.ts";

export function createD1Scheduler(
  db: D1Binding,
  { now = () => new Date() }: { now?: () => Date } = {},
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

  function rowToSchedule(row: Record<string, any>) {
    return {
      scheduleId: row.schedule_id,
      name: row.name,
      projectId: row.project_id,
      departmentId: row.department_id,
      expression: row.expression,
      payload: JSON.parse(row.payload_json || "{}"),
      nextRunAt: row.next_run_at,
      enabled: row.enabled === 1,
      owner: row.owner,
      lastRunAt: row.last_run_at,
      lastOutcome: row.last_outcome,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  return {
    async createSchedule({ scheduleId = null, name, projectId = null, departmentId = null, expression, payload = {}, nextRunAt, enabled = true, owner = null }: {
      scheduleId?: string | null; name: string; projectId?: string | null; departmentId?: string | null;
      expression: string; payload?: Record<string, unknown>; nextRunAt: string; enabled?: boolean; owner?: string | null;
    }) {
      if (!name || !expression || !nextRunAt) {
        throw new D1StoreError("INVALID_SCHEDULE", "name, expression and nextRunAt are required");
      }
      const id = scheduleId || `schedule_${crypto.randomUUID()}`;
      const timestamp = now().toISOString();
      await run(
        `INSERT INTO agent_schedules (schedule_id, name, project_id, department_id, expression, payload_json, next_run_at, enabled, owner, last_run_at, last_outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        id, name, projectId, departmentId, expression, JSON.stringify(payload), nextRunAt,
        enabled ? 1 : 0, owner, timestamp, timestamp,
      );
      return { scheduleId: id, name, nextRunAt, enabled };
    },

    async listSchedules({ enabled = null }: { enabled?: boolean | null } = {}) {
      const rows = enabled === null
        ? await all("SELECT * FROM agent_schedules ORDER BY next_run_at")
        : await all("SELECT * FROM agent_schedules WHERE enabled = ? ORDER BY next_run_at", enabled ? 1 : 0);
      return rows.map(rowToSchedule);
    },

    /**
     * Claim due schedules. nextRunAt is the NEXT run time supplied by the
     * scheduled handler's configured cadence; it is mandatory so a claimed
     * schedule never immediately becomes due again.
     */
    async claimDueSchedules({ nextRunAt }: { nextRunAt: string }) {
      if (!nextRunAt) throw new D1StoreError("INVALID_NEXT_RUN", "nextRunAt is required when claiming due schedules");
      const timestamp = now().toISOString();
      const rows = await all(
        "SELECT * FROM agent_schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at",
        timestamp,
      );
      const claimed = [];
      for (const row of rows) {
        await run(
          "UPDATE agent_schedules SET last_run_at = ?, next_run_at = ?, last_outcome = 'CLAIMED', updated_at = ? WHERE schedule_id = ?",
          timestamp, nextRunAt, timestamp, row.schedule_id,
        );
        claimed.push(rowToSchedule({ ...row, last_run_at: timestamp, next_run_at: nextRunAt, last_outcome: "CLAIMED" }));
      }
      return claimed;
    },

    async recordScheduleRun(scheduleId: string, outcome: string) {
      const timestamp = now().toISOString();
      await run(
        "UPDATE agent_schedules SET last_outcome = ?, updated_at = ? WHERE schedule_id = ?",
        outcome, timestamp, scheduleId,
      );
    },

    async setEnabled(scheduleId: string, enabled: boolean) {
      await run(
        "UPDATE agent_schedules SET enabled = ?, updated_at = ? WHERE schedule_id = ?",
        enabled ? 1 : 0, now().toISOString(), scheduleId,
      );
    },

    async get(scheduleId: string) {
      const row = await first("SELECT * FROM agent_schedules WHERE schedule_id = ?", scheduleId);
      if (!row) throw new D1StoreError("SCHEDULE_NOT_FOUND", `No schedule: ${scheduleId}`);
      return rowToSchedule(row);
    },
  };
}
