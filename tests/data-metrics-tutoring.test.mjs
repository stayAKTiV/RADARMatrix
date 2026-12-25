/**
 * RADARMatrix Data-Metrics Tutoring Engine Tests
 *
 * Verifies the daily learning loop:
 *   - the skill and agent are registered in the canonical registries and the
 *     agent has a full workforce profile (no invented duplicate agents)
 *   - a cycle is keyed by UTC day and is idempotent in D1
 *   - founder-fed sources are first-class and ranked above unverified ones
 *   - every lesson cites its sources; gaps are reported, never guessed
 *   - the metrics feed back into next-cycle sourcing queries
 *   - PROPOSED agents stay PROPOSED after tutoring
 *   - the bundled registries match the source JSON (Worker parity)
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const tutor = require('../apps/mcp-server/src/runtime/data-metrics-tutoring.cjs');
const wf = require('../apps/mcp-server/src/runtime/agent-workforce.cjs');
const { createD1TutoringStore } = await import('../apps/mcp-server/src/runtime/webhooks/d1-tutoring.ts');

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const MIGRATION_0007 = readFileSync(new URL('../apps/mcp-server/migrations/0007_tutoring.sql', import.meta.url), 'utf8');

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

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };
  const checkAsync = async (name, fn) => { try { await fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  const agentRegistry = readJson('../apps/agent-skills/agent-registry.json');
  const routingRegistry = readJson('../apps/agent-skills/registry.json');
  const workforceMap = readJson('../apps/agent-skills/workforce-map.json');

  check('T1: the tutoring skill is registered in the skill registry', () => {
    const skill = routingRegistry.skills.find((s) => s.id === 'data-metrics-tutoring-engine');
    assert.ok(skill, 'skill missing');
    assert.equal(skill.localExtension, true);
    assert.equal(skill.validationStatus, 'VALIDATED');
  });

  check('T2: the tutor agent is registered once and has a full workforce profile', () => {
    const matches = agentRegistry.agents.filter((a) => a.id === 'radar_data_metrics_tutor');
    assert.equal(matches.length, 1);
    const profile = workforceMap.agentProfiles.radar_data_metrics_tutor;
    assert.ok(profile);
    for (const f of wf.REQUIRED_PROFILE_FIELDS) assert.ok(f in profile, `missing ${f}`);
    assert.equal(profile.operational_health_state, 'PROPOSED');
  });

  check('T3: the workforce map still validates with zero errors', () => {
    const v = wf.validateWorkforce({ map: workforceMap, agentRegistry, routingRegistry });
    assert.equal(v.valid, true, v.errors.join('; '));
  });

  check('T4: cycle id is deterministic per UTC day and rejects bad input', () => {
    assert.equal(tutor.cycleIdFor('2026-12-19'), 'tutor_2026-12-19');
    assert.throws(() => tutor.cycleIdFor('19-12-2026'), /YYYY-MM-DD/);
  });

  check('T5: founder-fed sources rank above unverified ones', () => {
    const ranked = tutor.rankSources([
      { id: 'b', trust: 'UNVERIFIED', topics: ['metrics'] },
      { id: 'a', trust: 'FOUNDER', topics: ['metrics'] },
    ], ['metrics']);
    assert.equal(ranked[0].id, 'a');
  });

  check('T6: a cycle tutors every registered agent and cites sources; gaps are reported', () => {
    const result = tutor.runTutoringCycle({
      day: '2026-12-19',
      sources: [
        { id: 's1', title: 'Market intelligence sourcing guide', content: 'market intelligence research evidence', trust: 'FOUNDER', origin: 'founder', topics: ['market-intelligence'] },
        { id: 's2', title: 'Agent continuation handoff ledger', content: 'agent continuation handoff', trust: 'PRIMARY', topics: ['agent-continuation'] },
      ],
      agentRegistry, routingRegistry, workforceMap,
    });
    assert.equal(result.cycleId, 'tutor_2026-12-19');
    assert.equal(result.lessons.length, agentRegistry.agents.length);
    assert.equal(result.metrics.agentsTotal, agentRegistry.agents.length);
    assert.equal(result.metrics.founderSources, 1);
    for (const lesson of result.lessons) {
      assert.ok(Array.isArray(lesson.sourceIds));
      if (lesson.sourceIds.length === 0) assert.ok(lesson.gaps.length > 0, `${lesson.agentId} must report a gap`);
    }
    assert.ok(result.metrics.agentsTutored > 0);
  });

  check('T7: metrics feed back into next-cycle sourcing queries', () => {
    const result = tutor.runTutoringCycle({ day: '2026-12-19', sources: [{ id: 's1', title: 'Market intelligence guide', content: 'market intelligence', trust: 'FOUNDER', origin: 'founder', topics: ['market-intelligence'] }], agentRegistry, routingRegistry, workforceMap });
    assert.ok(result.nextQueries.length > 0);
    assert.ok(result.nextQueries.some((q) => q.reason === 'NO_SOURCE_FOR_AGENT'));
    assert.ok(result.nextQueries.some((q) => q.reason === 'RELATED_SOURCE_EXPANSION'));
  });

  check('T8: tutoring never promotes a PROPOSED agent', () => {
    const result = tutor.runTutoringCycle({ day: '2026-12-19', sources: [], agentRegistry, routingRegistry, workforceMap });
    for (const lesson of result.lessons) {
      const agent = agentRegistry.agents.find((a) => a.id === lesson.agentId);
      assert.equal(lesson.status, agent.status);
    }
  });

  await checkAsync('T9: D1 daily cycle is idempotent per day (no duplicate lessons or metrics)', async () => {
    const shim = createSqliteD1();
    shim.db.exec(MIGRATION_0007);
    const fixed = () => new Date('2026-12-19T06:00:00Z');
    const store = createD1TutoringStore(shim, { now: fixed });
    const first = await store.runDailyCycle({ day: '2026-12-19', sources: [{ id: 's1', title: 'Market intelligence', content: 'market intelligence', trust: 'FOUNDER', origin: 'founder' }] });
    const second = await store.runDailyCycle({ day: '2026-12-19', sources: [{ id: 's1', title: 'Market intelligence', content: 'market intelligence', trust: 'FOUNDER', origin: 'founder' }] });
    assert.equal(first.idempotentReplay, false);
    assert.equal(second.idempotentReplay, true);
    assert.equal(second.cycleId, first.cycleId);
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS c FROM tutoring_cycles').get().c, 1);
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS c FROM tutoring_lessons').get().c, agentRegistry.agents.length);
    assert.equal(shim.db.prepare('SELECT COUNT(*) AS c FROM tutoring_sources').get().c, 1);
    const stored = await store.cycles.get('tutor_2026-12-19');
    assert.equal(stored.metrics.agentsTotal, agentRegistry.agents.length);
    assert.ok(stored.nextQueries.length > 0);
  });

  await checkAsync('T10: bundled registries match the source JSON (Worker parity)', async () => {
    const bundled = await import('../apps/mcp-server/src/runtime/webhooks/bundled-registries.ts');
    assert.deepEqual(bundled.agentRegistry, agentRegistry);
    assert.deepEqual(bundled.routingRegistry, routingRegistry);
    assert.deepEqual(bundled.workforceMap, workforceMap);
  });

  console.log(`Data-metrics tutoring tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runAllTests();
  process.exit(r.failed > 0 ? 1 : 0);
}
