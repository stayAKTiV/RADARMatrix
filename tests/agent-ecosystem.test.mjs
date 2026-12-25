/**
 * RADARMatrix Agent Ecosystem Tests (Phase 2 foundation)
 *
 * Validates the canonical agent registry and the governed runtime:
 * registration, schema validation, unique ids, skill resolution, lifecycle
 * transitions, permission enforcement, execute authorization, audit events.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}

export async function runAllTests() {
  const registry = eco.loadAgentRegistry();
  const skillRegistry = eco.loadSkillRegistry();
  const skillIds = new Set(skillRegistry.skills.map((s) => s.id));

  // Registration + schema
  const validation = eco.validateRegistry(registry);
  check('E1: registry validates with zero errors', validation.valid);
  check('E2: registry contains the canonical agent set', validation.agentCount >= 11);
  check('E3: every agent id is unique', new Set(registry.agents.map((a) => a.id)).size === registry.agents.length);
  check('E4: every agent declares all required fields', registry.agents.every((a) => eco.REQUIRED_AGENT_FIELDS.every((f) => f in a)));
  check('E5: every agent skill resolves in the skill registry', registry.agents.every((a) => a.skills.every((s) => skillIds.has(s))));
  check('E6: every parent and dependency resolves', registry.agents.every((a) => (!a.parent || registry.agents.some((x) => x.id === a.parent)) && a.dependencies.every((d) => registry.agents.some((x) => x.id === d))));
  check('E7: reconciliation mapping targets exist in the routing registry', Object.values(registry.reconciliation.mapping).every((id) => registry.reconciliation.existingAgentIds.includes(id)));

  // Lifecycle
  const orch = eco.getAgent('radar_orchestrator', registry);
  check('E8: valid transition AVAILABLE -> ASSIGNED is allowed', eco.canTransition('AVAILABLE', 'ASSIGNED'));
  check('E9: invalid transition COMPLETED -> EXECUTING is rejected', !eco.canTransition('COMPLETED', 'EXECUTING'));
  check('E10: transition returns a new object without mutating the source', (() => { const a = { ...orch, status: 'AVAILABLE' }; const b = eco.transition(a, 'ASSIGNED'); return b.status === 'ASSIGNED' && a.status === 'AVAILABLE'; })());
  check('E11: unknown lifecycle state is rejected', (() => { try { eco.transition({ ...orch, status: 'AVAILABLE' }, 'NOPE'); return false; } catch (e) { return e.code === 'UNKNOWN_STATE'; } })());

  // Permissions
  const forge = eco.getAgent('radarforge_engineering_orchestrator', registry);
  check('E12: prepare action permitted when declared', eco.checkPermission(forge, 'implement_in_branch') === true);
  check('E13: prepare action denied when not declared', eco.checkPermission(eco.getAgent('cza_of_rem', registry), 'implement_in_branch') === false);
  check('E14: execute action is never granted by the registry alone', eco.checkPermission(forge, 'deploy_production') === false);
  check('E15: execute without human authorization is denied', (() => { try { eco.authorizeExecute(forge, 'deploy_production', null); return false; } catch (e) { return e.code === 'PERMISSION_DENIED' || e.code === 'AUTHORIZATION_REQUIRED'; } })());
  check('E16: execute with declared permission but no approval is denied', (() => { const a = { ...forge, permissions: { ...forge.permissions, execute: ['deploy_production'] } }; try { eco.authorizeExecute(a, 'deploy_production', {}); return false; } catch (e) { return e.code === 'AUTHORIZATION_REQUIRED'; } })());
  check('E17: execute with declared permission and explicit approval is allowed', (() => { const a = { ...forge, permissions: { ...forge.permissions, execute: ['deploy_production'] } }; const r = eco.authorizeExecute(a, 'deploy_production', { approved: true, approvedBy: 'owner' }); return r.allowed === true; })());
  check('E18: unknown agent is rejected', (() => { try { eco.getAgent('does_not_exist', registry); return false; } catch (e) { return e.code === 'UNKNOWN_AGENT'; } })());

  // Skill resolution + path safety
  const resolved = eco.resolveSkill('universal-agent-architect');
  check('E19: skill resolves to a file inside the registry root', resolved.file.includes('agent-skills'));
  check('E20: unknown skill is rejected', (() => { try { eco.resolveSkill('nope'); return false; } catch (e) { return e.code === 'UNKNOWN_SKILL'; } })());

  // Audit
  const log = eco.createAuditLog();
  log.record({ type: 'agent.registered', agentId: 'radar_orchestrator' });
  check('E21: audit log records events with timestamps', log.list().length === 1 && typeof log.list()[0].at === 'string');

  // Disabled agent cannot receive assignments
  check('E22: DISABLED agent cannot transition to ASSIGNED', !eco.canTransition('DISABLED', 'ASSIGNED'));

  console.log(`\nAgent ecosystem tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
