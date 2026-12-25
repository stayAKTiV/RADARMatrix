/**
 * RADARMatrix Agent Workforce Tests (directive: Phase F)
 *
 * Verifies the agent/department/skill wiring:
 *   - the workforce map invents no agents and references only real registry
 *     agents and real departments
 *   - every agent declares the full operational profile
 *   - every required skill resolves in the skill registry
 *   - PROPOSED agents stay PROPOSED (never promoted by the map)
 *   - the capability map covers the directive's ten departments
 *   - the bundled workforce map matches the source JSON (Worker parity)
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const wf = require('../apps/mcp-server/src/runtime/agent-workforce.cjs');
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed += 1; } catch (e) { failed += 1; console.error(`  FAIL ${name}: ${e.message}`); } };

  const map = wf.loadWorkforceMap();
  const agentRegistry = readJson('../apps/agent-skills/agent-registry.json');
  const routingRegistry = readJson('../apps/agent-skills/registry.json');

  check('F1: workforce map validates with zero errors', () => {
    const v = wf.validateWorkforce({ map, agentRegistry, routingRegistry });
    assert.equal(v.valid, true, v.errors.join('; '));
    assert.equal(v.agentCount, agentRegistry.agents.length);
  });

  check('F2: no invented agents — every profile references a canonical registry agent', () => {
    const ids = new Set(agentRegistry.agents.map((a) => a.id));
    for (const id of Object.keys(map.agentProfiles)) assert.ok(ids.has(id), `unknown agent ${id}`);
  });

  check('F3: every canonical agent has a workforce profile', () => {
    for (const a of agentRegistry.agents) assert.ok(map.agentProfiles[a.id], `missing profile ${a.id}`);
  });

  check('F4: every agent declares the full operational profile', () => {
    for (const [id, p] of Object.entries(map.agentProfiles)) {
      for (const f of wf.REQUIRED_PROFILE_FIELDS) assert.ok(f in p, `${id} missing ${f}`);
      assert.ok(typeof p.system_instructions === 'string' && p.system_instructions.length > 20, `${id} system instructions`);
      assert.ok(Array.isArray(p.escalation_rules) && p.escalation_rules.length > 0, `${id} escalation rules`);
      assert.ok(Array.isArray(p.verification_criteria) && p.verification_criteria.length > 0, `${id} verification criteria`);
      assert.ok(Array.isArray(p.knowledge_sources) && p.knowledge_sources.length > 0, `${id} knowledge sources`);
      assert.ok(p.model_requirements && p.model_requirements.tier, `${id} model requirements`);
      assert.ok(p.execution_policy && p.execution_policy.mode === 'prepare_only', `${id} execution policy`);
    }
  });

  check('F5: every agent required skill resolves in the skill registry', () => {
    const skills = new Set(routingRegistry.skills.map((s) => s.id));
    for (const a of agentRegistry.agents) for (const s of a.skills) assert.ok(skills.has(s), `${a.id}: unresolved ${s}`);
  });

  check('F6: every department reference exists in the routing registry', () => {
    const depts = new Set(routingRegistry.departments.map((d) => d.id));
    for (const d of map.directiveDepartments) for (const rid of d.registryDepartmentIds) assert.ok(depts.has(rid), `${d.id}: unknown ${rid}`);
  });

  check('F7: the map covers the directive ten departments', () => {
    assert.equal(map.directiveDepartments.length, 10);
    const names = map.directiveDepartments.map((d) => d.name).join(' | ');
    for (const expected of ['Master Intelligence', 'Presence and Growth', 'Community and Relationships', 'Brand and Creative', 'Music and Artist', 'Project and Engineering', 'Business and Commercial', 'Research and Innovation', 'Security and Infrastructure', 'RADAR Sonic']) {
      assert.ok(names.includes(expected), `missing department: ${expected}`);
    }
  });

  check('F8: PROPOSED agents stay PROPOSED (never promoted by the map)', () => {
    for (const a of agentRegistry.agents) {
      assert.equal(map.agentProfiles[a.id].operational_health_state, a.status, `${a.id} health state must equal registry status`);
    }
    const health = wf.workforceHealth({ map, agentRegistry, routingRegistry });
    const proposed = health.filter((h) => h.state === 'PROPOSED');
    assert.ok(proposed.length > 0, 'PROPOSED agents remain PROPOSED');
    for (const h of proposed) assert.equal(h.state, 'PROPOSED');
  });

  check('F9: capability map resolves agents, skills and departments', () => {
    const cm = wf.capabilityMap({ map, agentRegistry, routingRegistry });
    assert.equal(cm.length, 10);
    const allAgents = cm.flatMap((d) => d.agents);
    const uniqueAgents = new Set(allAgents.map((a) => a.id));
    assert.equal(uniqueAgents.size, agentRegistry.agents.length, 'every agent assigned to at least one department');
    for (const a of allAgents) for (const s of a.skills) assert.equal(s.resolved, true, `${a.id}:${s.id}`);
    for (const d of cm) assert.ok(d.registryDepartments.every((r) => r.name), `${d.id} registry department names resolve`);
  });

  check('F10: resolveAgentProfile returns the full operational profile', () => {
    const p = wf.resolveAgentProfile('radarforge_engineering_orchestrator', { map, agentRegistry, routingRegistry });
    assert.equal(p.department.id, 'project-engineering');
    assert.ok(p.systemInstructions.length > 20);
    assert.ok(p.requiredSkills.length > 0 && p.requiredSkills.every((s) => s.name));
    assert.ok(p.inputSchema && p.outputSchema);
    assert.equal(p.operationalHealthState, 'PROPOSED');
    assert.throws(() => wf.resolveAgentProfile('nope', { map, agentRegistry, routingRegistry }), /Unknown agent/);
  });

  check('F11: bundled workforce map matches the source JSON (Worker parity)', async () => {
    // dynamic import is async; verified in the async section below
  });

  check('F12: Control Centre workforce view reports real state or honest unavailability', () => {
    assert.equal(controlCentre.workforceView({}).available, false);
    const view = controlCentre.workforceView({ capabilityMap: wf.capabilityMap({ map, agentRegistry, routingRegistry }) });
    assert.equal(view.available, true);
    assert.equal(view.departments, 10);
    assert.equal(view.agents, agentRegistry.agents.length, 'unique agents counted once');
    assert.equal(view.unresolvedSkills.length, 0);
  });

  check('F13: dedicated community agent exists, is PROPOSED and leads Community and Relationships', () => {
    const agent = agentRegistry.agents.find((a) => a.id === 'radar_community_intelligence');
    assert.ok(agent, 'radar_community_intelligence must exist in the canonical registry');
    assert.equal(agent.status, 'PROPOSED');
    assert.equal(agent.permissions.execute.length, 0);
    assert.equal(agent.permissions.allowedMcpTools.length, 0);
    const dept = map.directiveDepartments.find((d) => d.id === 'community-relationships');
    assert.equal(dept.leadAgentId, 'radar_community_intelligence');
    assert.ok(dept.agentIds.includes('radar_community_intelligence'));
    const regDept = routingRegistry.departments.find((d) => d.id === 'fan-experience');
    assert.equal(regDept.leadAgentId, 'radar_community_intelligence');
  });

  check('F14: community agent profile is complete and its skills resolve', () => {
    const p = wf.resolveAgentProfile('radar_community_intelligence', { map, agentRegistry, routingRegistry });
    assert.equal(p.department.id, 'community-relationships');
    assert.equal(p.operationalHealthState, 'PROPOSED');
    assert.ok(p.requiredSkills.length > 0 && p.requiredSkills.every((s) => s.name));
    assert.ok(p.inputSchema && p.outputSchema);
    assert.ok(p.escalationRules.length > 0 && p.verificationCriteria.length > 0);
    assert.equal(p.executionPolicy.mode, 'prepare_only');
  });

  check('F15: no duplicate community agent — existing social agent is not duplicated', () => {
    const ids = agentRegistry.agents.map((a) => a.id);
    assert.equal(new Set(ids).size, ids.length);
    const community = agentRegistry.agents.filter((a) => a.domain === 'community');
    assert.equal(community.length, 1);
    assert.equal(community[0].id, 'radar_community_intelligence');
  });

  // Async: bundled parity
  try {
    const bundled = await import('../apps/mcp-server/src/runtime/webhooks/bundled-registries.ts');
    assert.deepEqual(bundled.workforceMap, map);
    passed += 1;
  } catch (e) {
    failed += 1;
    console.error(`  FAIL F11: ${e.message}`);
  }

  console.log(`Agent workforce tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runAllTests();
  process.exit(r.failed > 0 ? 1 : 0);
}
