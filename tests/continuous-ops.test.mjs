/**
 * RADARMatrix Continuous Operations Tests (directive: Phase G)
 *
 * Verifies:
 *   - operational health evaluation: queue backlog, retries, dead letters,
 *     stale tasks, provider/integration health, founder control state
 *   - missing metrics are UNKNOWN, never assumed healthy
 *   - idempotent scheduled health checks (same slot → same run, no duplicate
 *     alerts or incidents)
 *   - incident history: opened on CRITICAL, resolved only by an authorised
 *     actor, never deleted
 *   - the Worker scheduled handler runs the read-only health check even when
 *     the gateway is disabled (EVENT_GATEWAY_ENABLED = "false")
 *   - Control Centre continuous-ops view
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const ops = require('../apps/mcp-server/src/runtime/continuous-ops.cjs');
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const { createD1ContinuousOps } = await import('../apps/mcp-server/src/runtime/webhooks/d1-continuous-ops.ts');
const workerEntry = (await import('../apps/mcp-server/src/runtime/webhooks/event-gateway-worker.ts')).default;

const MIGRATION_0002 = readFileSync(new URL('../apps/mcp-server/migrations/0002_event_gateway.sql', import.meta.url), 'utf8');
const MIGRATION_0003 = readFileSync(new URL('../apps/mcp-server/migrations/0003_agent_operations.sql', import.meta.url), 'utf8');
const MIGRATION_0006 = readFileSync(new URL('../apps/mcp-server/migrations/0006_operations.sql', import.meta.url), 'utf8');
const MIGRATION_0008 = readFileSync(new URL('../apps/mcp-server/migrations/0008_canonical_task_envelope.sql', import.meta.url), 'utf8');

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function prepare(sql) {
    let values = [];
    const statement = {
      bind(...bindValues) { values = bindValues; return statement; },
      async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      async all() { return { results: db.prepare(sql).all(...values), success: true }; },
      async first(column) { const row = db.prepare(sql).get(...values); if (!row) return null; return column ? row[column] : row; },
    };
    return statement;
  }
  return { db, prepare, async batch() { throw new Error('not implemented'); }, async exec(sql) { db.exec(sql); } };
}

function freshD1() {
  const shim = createSqliteD1();
  shim.db.exec(MIGRATION_0002);
  shim.db.exec(MIGRATION_0003);
  shim.db.exec(MIGRATION_0006);
  shim.db.exec(MIGRATION_0008);
  return shim;
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };
  const checkAsync = async (name, fn) => { try { await fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  check('G1: healthy operational state reports OK with no alerts', () => {
    const h = ops.evaluateOperationalHealth({
      queueSummary: { total: 0, byStatus: {} },
      heartbeats: [{ agentId: 'a', failureCount: 0, lastHeartbeatAt: new Date().toISOString(), operationalMode: 'READY', healthStatus: 'HEALTHY' }],
      providerLifecycle: { providers: [{ id: 'p', lifecycle: 'AVAILABLE' }] },
      integrationSummary: { stateCounts: { AVAILABLE: 2 } },
      processingPaused: false,
      staleTasks: [],
      authenticationFailures: 0,
      processingLatencyMs: 100,
      taskSuccessRate: 1,
    });
    assert.equal(h.status, 'OK');
    assert.equal(h.alerts.length, 0);
  });

  check('G2: missing metrics are UNKNOWN, never assumed healthy', () => {
    const h = ops.evaluateOperationalHealth({});
    assert.equal(h.status, 'UNKNOWN');
    for (const m of ['queueDepth', 'deadLetters', 'heartbeats', 'staleTasks', 'providerHealth', 'integrationHealth', 'founderControlState']) {
      assert.ok(h.unknownMetrics.includes(m), `missing unknown metric: ${m}`);
    }
  });

  check('G3: backlog, retries, dead letters, stale tasks, provider and integration failures raise alerts', () => {
    const h = ops.evaluateOperationalHealth({
      queueSummary: { total: 500, byStatus: { QUEUED: 480, RETRYABLE: 40, DEAD_LETTER: 9 } },
      heartbeats: [{ agentId: 'a', failureCount: 9, lastHeartbeatAt: new Date(Date.now() - 3600000).toISOString(), operationalMode: 'FAILED', healthStatus: 'UNHEALTHY' }],
      providerLifecycle: { providers: [{ id: 'p1', lifecycle: 'FAILED' }] },
      integrationSummary: { stateCounts: { UNAVAILABLE: 1 } },
      processingPaused: true,
      staleTasks: [{ id: 't1' }],
    });
    assert.equal(h.status, 'CRITICAL');
    const cats = h.alerts.map((a) => a.category);
    for (const c of ['queue_depth', 'dead_letters', 'retry_backlog', 'stale_tasks', 'provider_health', 'integration_health', 'founder_control', 'agent_failures', 'heartbeat_stale', 'agent_unhealthy']) {
      assert.ok(cats.includes(c), `missing alert: ${c}`);
    }
    assert.ok(h.alerts.some((a) => a.category === 'founder_control' && a.severity === 'INFO'));
  });

  check('G4: health-check run id is deterministic per slot', () => {
    const fixed = () => new Date('2026-12-19T10:07:00Z');
    assert.equal(ops.healthCheckRunId(null, fixed), ops.healthCheckRunId(null, fixed));
    assert.equal(ops.healthCheckRunId('slot-1', fixed), 'health_slot-1');
    assert.notEqual(ops.healthCheckRunId(null, () => new Date('2026-12-19T10:12:00Z')), ops.healthCheckRunId(null, fixed));
  });

  await checkAsync('G5: scheduled health check is idempotent per slot (no duplicate alerts or incidents)', async () => {
    const shim = freshD1();
    const fixed = () => new Date('2026-12-19T10:00:00Z');
    const continuous = createD1ContinuousOps(shim, { now: fixed });
    const first = await continuous.runHealthCheck({ slot: 'slot-a' });
    const second = await continuous.runHealthCheck({ slot: 'slot-a' });
    assert.equal(first.idempotentReplay, false);
    assert.equal(second.idempotentReplay, true);
    assert.equal(second.runId, first.runId);
    assert.equal((await continuous.runs.list()).length, 1);
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS c FROM system_alerts').get().c, first.alertsCount);
  });

  await checkAsync('G6: CRITICAL health check opens an incident; resolution requires authorization; history is append-only', async () => {
    const shim = freshD1();
    const fixed = () => new Date('2026-12-19T10:00:00Z');
    const continuous = createD1ContinuousOps(shim, {
      now: fixed,
      authorizer: async ({ actorId }) => actorId === 'founder',
    });
    // Seed a dead-lettered task to force a CRITICAL evaluation.
    shim.db.prepare("INSERT INTO agent_tasks (task_id, kind, priority, status, cycle_stage, input_json, max_attempts, execution_log_json, created_at, updated_at) VALUES ('t1','agent.plan','P3','DEAD_LETTER','OBSERVE','{}',3,'[]','2026-12-19T09:00:00Z','2026-12-19T09:00:00Z')").run();
    for (let i = 0; i < 6; i += 1) {
      shim.db.prepare("INSERT INTO agent_tasks (task_id, kind, priority, status, cycle_stage, input_json, max_attempts, execution_log_json, created_at, updated_at) VALUES (?,'agent.plan','P3','DEAD_LETTER','OBSERVE','{}',3,'[]','2026-12-19T09:00:00Z','2026-12-19T09:00:00Z')").run(`t${i + 2}`);
    }
    const run = await continuous.runHealthCheck({ slot: 'slot-critical' });
    assert.equal(run.status, 'CRITICAL');
    const incidents = await continuous.incidents.list();
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].status, 'OPEN');
    await assert.rejects(() => continuous.incidents.resolve(incidents[0].incidentId, { actorId: 'intruder', authorization: 'x' }), /authorization required/);
    const resolved = await continuous.incidents.resolve(incidents[0].incidentId, { actorId: 'founder', authorization: 'owner-session' });
    assert.equal(resolved.status, 'RESOLVED');
    assert.throws(() => shim.db.prepare('DELETE FROM operational_incidents').run(), /append-only/);
  });

  await checkAsync('G7: Worker scheduled handler runs read-only health check when gateway is disabled', async () => {
    const shim = freshD1();
    const env = { EVENT_DB: shim, EVENT_GATEWAY_ENABLED: 'false' };
    await workerEntry.scheduled({}, env);
    const runs = shim.db.prepare('SELECT * FROM health_check_runs').all();
    assert.equal(runs.length, 1);
    const heartbeat = shim.db.prepare("SELECT * FROM agent_heartbeats WHERE agent_id = 'event-gateway-scheduler'").get();
    assert.equal(heartbeat.operational_mode, 'DISABLED');
    // No task processing happened while disabled.
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS c FROM agent_tasks').get().c, 0);
  });

  check('G8: Control Centre continuous-ops view reports real state or honest unavailability', () => {
    assert.equal(controlCentre.continuousOpsView({}).available, false);
    const view = controlCentre.continuousOpsView({
      latestRun: { runId: 'health_x', status: 'OK' },
      incidents: [{ incidentId: 'i1', status: 'OPEN' }, { incidentId: 'i2', status: 'RESOLVED' }],
      processingPaused: false,
    });
    assert.equal(view.available, true);
    assert.equal(view.openIncidents.length, 1);
    assert.equal(view.incidentCount, 2);
  });

  console.log(`Continuous operations tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runAllTests();
  process.exit(r.failed > 0 ? 1 : 0);
}
