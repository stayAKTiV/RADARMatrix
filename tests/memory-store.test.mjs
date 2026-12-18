/**
 * RADARMatrix Governed Memory Store Tests
 *
 * Validates per-agent memory policy enforcement:
 *  - founder policy (CZA OF REM) reads founder/organization/project, writes founder only;
 *  - organization policy (All Father) reads organization/project, not founder;
 *  - project policy reads only its own project context;
 *  - audit policy (IRUS) reads audit only, not founder/organization/project;
 *  - research policy reads research/project;
 *  - session records are owner-only;
 *  - execution history is runtime-written, agent reads own records only;
 *  - audit records are append-only and audit-policy readable only;
 *  - provenance: MODEL_GENERATED is never returned as a verified fact;
 *  - every read/write is traceable in the audit log.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createMemoryStore, MemoryStoreError } = require('../apps/mcp-server/src/runtime/memory-store.cjs');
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

export async function runAllTests() {
  const auditLog = eco.createAuditLog();
  const store = createMemoryStore({ auditLog });

  // --- Writes under policy ---
  const founderRec = store.write('cza_of_rem', { scope: 'founder', content: 'Founder principle: evidence before claims.', provenance: 'VERIFIED', verifiedBy: 'owner' });
  check('M1: founder policy can write founder memory', founderRec.scope === 'founder' && founderRec.retention === 'institutional');
  check('M2: founder policy cannot write organization memory', throwsCode(() => store.write('cza_of_rem', { scope: 'organization', content: 'x' }), 'PERMISSION_DENIED'));
  check('M3: founder policy cannot write audit memory', throwsCode(() => store.write('cza_of_rem', { scope: 'audit', content: 'x' }), 'PERMISSION_DENIED'));

  const orgRec = store.write('rem_all_father', { scope: 'organization', content: 'REM institutional context.' });
  check('M4: organization policy can write organization memory', orgRec.scope === 'organization');
  check('M5: organization policy cannot write founder memory', throwsCode(() => store.write('rem_all_father', { scope: 'founder', content: 'x' }), 'PERMISSION_DENIED'));

  const projA = store.write('radarforge_engineering_orchestrator', { scope: 'project', projectId: 'proj_a', content: 'Project A architecture note.' });
  const projB = store.write('radarforge_engineering_orchestrator', { scope: 'project', projectId: 'proj_b', content: 'Project B secret note.' });
  check('M6: project write requires a projectId', throwsCode(() => store.write('radarforge_engineering_orchestrator', { scope: 'project', content: 'x' }), 'PROJECT_REQUIRED'));

  const researchRec = store.write('succubus_research_intelligence', { scope: 'research', content: 'Primary source: RFC 9110.', provenance: 'VERIFIED', verifiedBy: 'succubus' });
  check('M7: research policy can write research memory', researchRec.scope === 'research' && researchRec.retention === 'knowledge');

  const modelRec = store.write('succubus_research_intelligence', { scope: 'research', content: 'Model guess: maybe X.', provenance: 'MODEL_GENERATED' });
  check('M8: MODEL_GENERATED record is stored with its provenance', modelRec.provenance === 'MODEL_GENERATED');
  check('M9: VERIFIED requires an explicit verifiedBy', throwsCode(() => store.write('succubus_research_intelligence', { scope: 'research', content: 'x', provenance: 'VERIFIED' }), 'VERIFICATION_ATTRIBUTION_REQUIRED'));

  // --- Reads under policy ---
  const czaRead = store.read('cza_of_rem', { projectId: 'proj_a' });
  check('M10: founder policy reads founder, organization and its project context', czaRead.records.some((r) => r.scope === 'founder') && czaRead.records.some((r) => r.scope === 'organization') && czaRead.records.some((r) => r.id === projA.id));
  check('M11: founder policy does not read another project', !czaRead.records.some((r) => r.id === projB.id));
  check('M12: founder policy does not read research memory', !czaRead.records.some((r) => r.scope === 'research'));

  const fatherRead = store.read('rem_all_father', { projectId: 'proj_a' });
  check('M13: organization policy reads organization and project, not founder', fatherRead.records.some((r) => r.scope === 'organization') && !fatherRead.records.some((r) => r.scope === 'founder'));

  const forgeRead = store.read('radarforge_engineering_orchestrator', { projectId: 'proj_a' });
  check('M14: project policy reads only its own project context', forgeRead.records.length === 1 && forgeRead.records[0].id === projA.id);
  check('M15: project policy with no projectId reads no project records', store.read('radarforge_engineering_orchestrator').records.length === 0);

  const irusRead = store.read('irus_security_intelligence');
  check('M16: audit policy (IRUS) reads no founder/organization/project/research memory', irusRead.records.length === 0);

  const succRead = store.read('succubus_research_intelligence', { projectId: 'proj_a' });
  check('M17: research policy reads research and its project context', succRead.records.some((r) => r.scope === 'research') && succRead.records.some((r) => r.id === projA.id));

  // --- Verified facts exclude model-generated ---
  const facts = store.getVerifiedFacts('succubus_research_intelligence');
  check('M18: verified facts exclude MODEL_GENERATED records', facts.records.every((r) => r.provenance === 'VERIFIED') && !facts.records.some((r) => r.id === modelRec.id));
  check('M19: verified facts include the verified research record', facts.records.some((r) => r.id === researchRec.id));

  // --- Session memory is owner-only ---
  const sess = store.write('radar_orchestrator', { scope: 'session', sessionId: 's1', content: 'Session scratch.' });
  check('M20: session write requires a sessionId', throwsCode(() => store.write('radar_orchestrator', { scope: 'session', content: 'x' }), 'SESSION_REQUIRED'));
  check('M21: session record is readable by its owner in the same session', store.read('radar_orchestrator', { sessionId: 's1' }).records.some((r) => r.id === sess.id));
  check('M22: session record is not readable in another session', !store.read('radar_orchestrator', { sessionId: 's2' }).records.some((r) => r.id === sess.id));
  check('M23: session record is not readable by another agent', !store.read('radar_master_intelligence', { sessionId: 's1' }).records.some((r) => r.id === sess.id));

  // --- Execution history and audit records ---
  const execRec = store.write('runtime', { scope: 'execution', content: JSON.stringify({ agentId: 'radar_orchestrator', outcome: 'PLANNED' }), provenance: 'VERIFIED', verifiedBy: 'runtime' });
  check('M24: runtime actor can write execution history', execRec.scope === 'execution');
  check('M25: runtime actor cannot write founder memory', throwsCode(() => store.write('runtime', { scope: 'founder', content: 'x' }), 'PERMISSION_DENIED'));
  check('M26: an agent cannot write execution history directly', throwsCode(() => store.write('radar_orchestrator', { scope: 'execution', content: 'x' }), 'PERMISSION_DENIED'));
  check('M27: an agent cannot write audit records directly', throwsCode(() => store.write('irus_security_intelligence', { scope: 'audit', content: 'x' }), 'PERMISSION_DENIED'));
  const auditRec = store.write('runtime', { scope: 'audit', content: 'Audit event: permission check.', provenance: 'VERIFIED', verifiedBy: 'runtime' });
  check('M28: audit policy (IRUS) reads audit records', store.read('irus_security_intelligence').records.some((r) => r.id === auditRec.id));
  check('M29: non-audit policy does not read audit records', !store.read('cza_of_rem').records.some((r) => r.id === auditRec.id));

  // --- Traceability ---
  check('M30: every read returns a trace with policy and scopes', czaRead.trace.policy === 'founder' && Array.isArray(czaRead.trace.readScopes) && typeof czaRead.trace.traceId === 'string');
  const events = auditLog.list();
  check('M31: audit log records memory.write and memory.read events', events.some((e) => e.type === 'memory.write') && events.some((e) => e.type === 'memory.read'));

  // --- Search respects policy ---
  const search = store.search('radarforge_engineering_orchestrator', 'secret', { projectId: 'proj_a' });
  check('M32: search does not leak another project record', search.records.length === 0);

  // --- Unknown agent / scope ---
  check('M33: unknown agent is rejected', throwsCode(() => store.read('nope'), 'UNKNOWN_AGENT'));
  check('M34: unknown scope is rejected', throwsCode(() => store.write('cza_of_rem', { scope: 'nope', content: 'x' }), 'UNKNOWN_SCOPE'));

  console.log(`\nMemory store tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
