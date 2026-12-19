/**
 * RADARMatrix Agent Runtime Adapter Tests
 *
 * Validates the adapters for every agent in the canonical registry:
 *  - registration and schema validation for all 12 agents;
 *  - the nine PROPOSED agents have working adapters;
 *  - deterministic planning (no model call, no side effects);
 *  - input validation and error handling;
 *  - permission enforcement (prepare vs execute, human authorization);
 *  - memory policy enforcement through the adapter;
 *  - audit events on plan creation/rejection;
 *  - honest status report (no agent verified operational).
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const adapters = require('../apps/mcp-server/src/runtime/agent-adapters.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return e.code === code; }
}

const PROPOSED = [
  'cza_of_rem', 'succubus_research_intelligence', 'rem_all_father', 'icarus_trend_intelligence',
  'irus_security_intelligence', 'radarforge_engineering_orchestrator', 'radar_animation_intelligence',
  'radar_sonic_engine', 'radar_brand_growth_intelligence', 'radar_community_intelligence',
];

export async function runAllTests() {
  const registry = eco.loadAgentRegistry();
  const reg = adapters.createAdapterRegistry({ registry });

  // --- Registration ---
  check('A1: an adapter exists for every agent in the registry', registry.agents.every((a) => reg.has(a.id)));
  check('A2: all ten PROPOSED agents have adapters', PROPOSED.every((id) => reg.has(id)));
  check('A3: every adapter validates against the runtime contracts', registry.agents.every((a) => reg.get(a.id).validate().valid));
  check('A4: unknown agent adapter is rejected', throwsCode(() => reg.get('nope'), 'UNKNOWN_AGENT'));

  // --- Planning for each PROPOSED agent ---
  for (const id of PROPOSED) {
    const adapter = reg.get(id);
    const input = {};
    for (const field of adapter.agent.input_schema.required || []) input[field] = 'Assess the current state and report evidence.';
    const plan = adapter.plan(input);
    check(`A5:${id} plan is PLANNED with no model call or side effects`, plan.status === 'PLANNED' && plan.execution.started === false && plan.execution.modelInvoked === false && plan.execution.sideEffectsPerformed === false);
    check(`A6:${id} plan resolves all declared skills`, plan.skills.length === adapter.agent.skills.length);
  }

  // --- Input validation ---
  const cza = reg.get('cza_of_rem');
  check('A7: missing required input is rejected', throwsCode(() => cza.plan({}), 'INVALID_INPUT'));
  check('A8: non-string required input is rejected', throwsCode(() => cza.plan({ request: 42 }), 'INVALID_INPUT'));

  // --- Permissions ---
  const forge = reg.get('radarforge_engineering_orchestrator');
  check('A9: prepare action permitted when declared', forge.canPrepare('implement_in_branch') === true);
  check('A10: prepare action denied when not declared', cza.canPrepare('implement_in_branch') === false);
  check('A11: execute action is never granted by the registry alone', forge.canPrepare('deploy_production') === false);
  check('A12: execute without human authorization is denied', throwsCode(() => forge.authorizeExecute('deploy_production', null), 'PERMISSION_DENIED'));
  check('A13: execute with declared permission but no approval is denied', (() => {
    const a = { ...forge.agent, permissions: { ...forge.agent.permissions, execute: ['deploy_production'] } };
    try { eco.authorizeExecute(a, 'deploy_production', {}); return false; } catch (e) { return e.code === 'AUTHORIZATION_REQUIRED'; }
  })());

  // --- Memory policy through the adapter ---
  const succ = reg.get('succubus_research_intelligence');
  reg.memoryStore.write('succubus_research_intelligence', { scope: 'research', content: 'Research note.' });
  reg.memoryStore.write('cza_of_rem', { scope: 'founder', content: 'Founder note.' });
  const succInput = {};
  for (const field of succ.agent.input_schema.required || []) succInput[field] = 'Summarize research.';
  const succPlan = succ.plan(succInput);
  check('A14: adapter reads only memory its policy allows', succPlan.memoryRecords === 1);
  const czaPlan = cza.plan({ request: 'Summarize founder context.' });
  check('A15: founder adapter reads founder memory', czaPlan.memoryRecords >= 1);

  // --- Execution history ---
  const execRec = forge.recordExecution({ outcome: 'PLANNED', note: 'plan only' });
  check('A16: adapter records execution history through the runtime actor', execRec.scope === 'execution' && execRec.ownerAgentId === null);
  check('A17: invalid execution event is rejected', throwsCode(() => forge.recordExecution({}), 'INVALID_EXECUTION_EVENT'));

  // --- Audit events ---
  const events = reg.auditLog.list();
  check('A18: plan creation is audited', events.some((e) => e.type === 'agent.plan.created'));
  check('A19: plan rejection is audited', events.some((e) => e.type === 'agent.plan.rejected'));
  check('A20: execution recording is audited', events.some((e) => e.type === 'agent.execution.recorded'));

  // --- Honest status report ---
  const report = adapters.statusReport({ registry });
  check('A21: status report covers every agent', report.length === registry.agents.length);
  check('A22: no agent is reported verified operational', report.every((r) => r.verifiedOperational === false));
  check('A23: every agent is designed and implemented', report.every((r) => r.designed === true && r.implemented === true));
  check('A24: integrations are reported non-operational (connection UNKNOWN)', report.every((r) => r.integrations.every((i) => i.operational === false)));

  console.log(`\nAgent adapter tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
