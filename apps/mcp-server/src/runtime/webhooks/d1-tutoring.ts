/**
 * RADARMatrix D1 Tutoring Store (Data-Metrics Tutoring Engine)
 *
 * Durable, idempotent daily tutoring cycles. A cycle is keyed by its UTC day
 * (tutor_YYYY-MM-DD): re-running the same day returns the existing cycle and
 * never duplicates sources, lessons or metrics.
 */

import { D1StoreError, type D1Binding } from "./d1-event-store.ts";
import { runTutoringCycle, cycleIdFor } from "../data-metrics-tutoring.cjs";

export function createD1TutoringStore(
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

  const cycles = {
    async get(cycleId: string) {
      const row = await first("SELECT * FROM tutoring_cycles WHERE cycle_id = ?", cycleId);
      if (!row) return null;
      const lessons = await all("SELECT * FROM tutoring_lessons WHERE cycle_id = ? ORDER BY agent_id", cycleId);
      return {
        cycleId: row.cycle_id,
        day: row.day,
        metrics: JSON.parse(row.metrics_json || "{}"),
        nextQueries: JSON.parse(row.next_queries_json || "[]"),
        startedAt: row.started_at,
        completedAt: row.completed_at,
        lessons: lessons.map((l) => ({
          agentId: l.agent_id,
          departmentId: l.department_id,
          status: l.status,
          skillIds: JSON.parse(l.skill_ids_json || "[]"),
          sourceIds: JSON.parse(l.source_ids_json || "[]"),
          summary: l.summary,
          gaps: JSON.parse(l.gaps_json || "[]"),
        })),
      };
    },
    async list() {
      const rows = await all("SELECT * FROM tutoring_cycles ORDER BY day");
      return rows.map((row) => ({
        cycleId: row.cycle_id,
        day: row.day,
        metrics: JSON.parse(row.metrics_json || "{}"),
        completedAt: row.completed_at,
      }));
    },
  };

  const sources = {
    /** Founder command: store a founder-origin source (idempotent by id). */
    async upsert(source: any) {
      const stamp = now().toISOString();
      const prior = await first("SELECT source_id, first_seen_at FROM tutoring_sources WHERE source_id = ?", source.id);
      if (prior) {
        await run(
          "UPDATE tutoring_sources SET url = ?, title = ?, kind = ?, trust = ?, origin = ?, topics_json = ?, content = ?, last_seen_at = ? WHERE source_id = ?",
          source.url, source.title, source.kind, source.trust, source.origin, JSON.stringify(source.topics || []), source.content || "", stamp, source.id,
        );
      } else {
        await run(
          "INSERT INTO tutoring_sources (source_id, url, title, kind, trust, origin, topics_json, content, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          source.id, source.url, source.title, source.kind, source.trust, source.origin, JSON.stringify(source.topics || []), source.content || "", stamp, stamp,
        );
      }
      return { ...source, firstSeenAt: prior ? prior.first_seen_at : stamp, lastSeenAt: stamp };
    },
    async listFounder() {
      const rows = await all("SELECT * FROM tutoring_sources WHERE origin = 'founder' ORDER BY first_seen_at");
      return rows.map((row) => ({
        id: row.source_id,
        url: row.url,
        title: row.title,
        kind: row.kind,
        trust: row.trust,
        origin: row.origin,
        topics: JSON.parse(row.topics_json || "[]"),
        content: row.content,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
      }));
    },
    async list() {
      const rows = await all("SELECT * FROM tutoring_sources ORDER BY first_seen_at");
      return rows.map((row) => ({
        id: row.source_id,
        url: row.url,
        title: row.title,
        kind: row.kind,
        trust: row.trust,
        origin: row.origin,
        topics: JSON.parse(row.topics_json || "[]"),
        content: row.content,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
      }));
    },
  };

  /**
   * Run one daily tutoring cycle. Idempotent per day: if the cycle already
   * exists it is returned unchanged (no duplicate lessons or metrics).
   */
  async function runDailyCycle({ day, sources: fedSources = [] }: { day: string; sources?: any[] }) {
    const cycleId = cycleIdFor(day);
    const existing = await cycles.get(cycleId);
    if (existing) return { ...existing, idempotentReplay: true };

    const startedAt = now().toISOString();
    const result = runTutoringCycle({ day, sources: fedSources });

    for (const source of result.sources) {
      const prior = await first("SELECT source_id FROM tutoring_sources WHERE source_id = ?", source.id);
      if (prior) {
        await run(
          "UPDATE tutoring_sources SET url = ?, title = ?, kind = ?, trust = ?, origin = ?, topics_json = ?, content = ?, last_seen_at = ? WHERE source_id = ?",
          source.url, source.title, source.kind, source.trust, source.origin, JSON.stringify(source.topics), source.content, startedAt, source.id,
        );
      } else {
        await run(
          "INSERT INTO tutoring_sources (source_id, url, title, kind, trust, origin, topics_json, content, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          source.id, source.url, source.title, source.kind, source.trust, source.origin, JSON.stringify(source.topics), source.content, startedAt, startedAt,
        );
      }
    }

    for (const lesson of result.lessons) {
      await run(
        "INSERT INTO tutoring_lessons (cycle_id, agent_id, department_id, status, skill_ids_json, source_ids_json, summary, gaps_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        cycleId, lesson.agentId, lesson.departmentId, lesson.status, JSON.stringify(lesson.skillIds), JSON.stringify(lesson.sourceIds), lesson.summary, JSON.stringify(lesson.gaps), startedAt,
      );
    }

    const completedAt = now().toISOString();
    await run(
      "INSERT INTO tutoring_cycles (cycle_id, day, metrics_json, next_queries_json, started_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
      cycleId, day, JSON.stringify(result.metrics), JSON.stringify(result.nextQueries), startedAt, completedAt,
    );

    return {
      cycleId,
      day,
      metrics: result.metrics,
      nextQueries: result.nextQueries,
      lessons: result.lessons,
      startedAt,
      completedAt,
      idempotentReplay: false,
    };
  }

  return { cycles, sources, runDailyCycle };
}
