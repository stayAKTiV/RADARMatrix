/**
 * RADARMatrix Durable Memory Backend Tests
 *
 * Validates the file-backed backend behind the governed memory store interface:
 *  - persistence across store re-instantiation (records and sequence survive);
 *  - policy enforcement is identical on the durable backend;
 *  - audit records are append-only (cannot be removed or modified);
 *  - initialization creates the storage; corrupt snapshots fail closed;
 *  - migration of a v0 snapshot (no schemaVersion) to v1;
 *  - purgeExpired never removes audit records.
 */
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const durable = require('../apps/mcp-server/src/runtime/memory-store-durable.cjs');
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
  const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-memory-'));
  try {
    // --- Initialization ---
    const store1 = durable.createDurableMemoryStore({ dataDir: dir });
    check('D1: init creates the snapshot and audit log files', existsSync(join(dir, 'memory.json')) && existsSync(join(dir, 'memory.audit.ndjson')));
    check('D2: store reports durable', store1.durable === true);

    // --- Writes persist across re-instantiation ---
    const founder = store1.write('cza_of_rem', { scope: 'founder', content: 'Founder principle: evidence before claims.', provenance: 'VERIFIED', verifiedBy: 'owner' });
    const projA = store1.write('radarforge_engineering_orchestrator', { scope: 'project', projectId: 'proj_a', content: 'Project A note.' });
    const projB = store1.write('radarforge_engineering_orchestrator', { scope: 'project', projectId: 'proj_b', content: 'Project B secret.' });
    const modelRec = store1.write('succubus_research_intelligence', { scope: 'research', content: 'Model guess.', provenance: 'MODEL_GENERATED' });
    const auditRec = store1.write('runtime', { scope: 'audit', content: 'Audit event: permission check.', provenance: 'VERIFIED', verifiedBy: 'runtime' });

    const store2 = durable.createDurableMemoryStore({ dataDir: dir });
    check('D3: records survive re-instantiation', store2.size() === store1.size());
    const czaRead = store2.read('cza_of_rem', { projectId: 'proj_a' });
    check('D4: founder record is readable after restart', czaRead.records.some((r) => r.id === founder.id));
    check('D5: project boundary holds after restart', czaRead.records.some((r) => r.id === projA.id) && !czaRead.records.some((r) => r.id === projB.id));
    check('D6: verified facts exclude MODEL_GENERATED after restart', !store2.getVerifiedFacts('succubus_research_intelligence').records.some((r) => r.id === modelRec.id));
    check('D7: audit record is readable by audit policy after restart', store2.read('irus_security_intelligence').records.some((r) => r.id === auditRec.id));

    // --- Sequence continues (no id collision) ---
    const next = store2.write('rem_all_father', { scope: 'organization', content: 'Org context.' });
    check('D8: new record after restart gets a fresh id', next.id !== founder.id && next.id !== auditRec.id && store2.size() === store1.size() + 1);

    // --- Policy enforcement identical on durable backend ---
    check('D9: founder policy cannot write organization memory (durable)', throwsCode(() => store2.write('cza_of_rem', { scope: 'organization', content: 'x' }), 'PERMISSION_DENIED'));
    check('D10: agent cannot write audit records (durable)', throwsCode(() => store2.write('irus_security_intelligence', { scope: 'audit', content: 'x' }), 'PERMISSION_DENIED'));
    check('D11: VERIFIED requires verifiedBy (durable)', throwsCode(() => store2.write('succubus_research_intelligence', { scope: 'research', content: 'x', provenance: 'VERIFIED' }), 'VERIFICATION_ATTRIBUTION_REQUIRED'));
    check('D12: project write requires projectId (durable)', throwsCode(() => store2.write('radarforge_engineering_orchestrator', { scope: 'project', content: 'x' }), 'PROJECT_REQUIRED'));

    // --- Audit append-only ---
    const auditLines = readFileSync(join(dir, 'memory.audit.ndjson'), 'utf8').trim().split('\n').filter(Boolean);
    check('D13: audit record is appended to the audit log', auditLines.some((l) => JSON.parse(l).id === auditRec.id));
    const persistence = store2.persistence;
    const snap = persistence.load();
    const withoutAudit = { ...snap, records: snap.records.filter((r) => r.id !== auditRec.id) };
    check('D14: save refuses a snapshot that drops an audit record', throwsCode(() => persistence.save(withoutAudit), 'AUDIT_APPEND_ONLY'));
    const modified = { ...snap, records: snap.records.map((r) => (r.id === auditRec.id ? { ...r, content: 'tampered' } : r)) };
    check('D15: save refuses a snapshot that modifies an audit record', throwsCode(() => persistence.save(modified), 'AUDIT_APPEND_ONLY'));

    // --- purgeExpired never removes audit records ---
    const expiring = store2.write('radar_orchestrator', { scope: 'session', sessionId: 's1', content: 'scratch', expiresAt: '2000-01-01T00:00:00.000Z' });
    const removed = store2.purgeExpired();
    check('D16: purgeExpired removes expired session record', removed === 1 && !store2.read('radar_orchestrator', { sessionId: 's1' }).records.some((r) => r.id === expiring.id));
    check('D17: purgeExpired never removes audit records', store2.read('irus_security_intelligence').records.some((r) => r.id === auditRec.id));

    // --- Corrupt snapshot fails closed ---
    const badDir = mkdtempSync(join(tmpdir(), 'radarmatrix-memory-bad-'));
    try {
      writeFileSync(join(badDir, 'memory.json'), '{not json', 'utf8');
      check('D18: corrupt snapshot fails closed', throwsCode(() => durable.createDurableMemoryStore({ dataDir: badDir }), 'CORRUPT_SNAPSHOT'));
    } finally { rmSync(badDir, { recursive: true, force: true }); }

    // --- Migration: v0 snapshot (no schemaVersion) ---
    const migDir = mkdtempSync(join(tmpdir(), 'radarmatrix-memory-mig-'));
    try {
      writeFileSync(join(migDir, 'memory.json'), JSON.stringify({ sequence: 1, records: [{ id: 'mem_000001', scope: 'founder', projectId: null, sessionId: null, ownerAgentId: 'cza_of_rem', content: 'legacy', provenance: 'UNVERIFIED', verifiedBy: null, source: null, tags: [], retention: 'institutional', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: null }] }), 'utf8');
      const migrated = durable.createDurableMemoryStore({ dataDir: migDir });
      check('D19: v0 snapshot is migrated and readable', migrated.read('cza_of_rem').records.some((r) => r.id === 'mem_000001'));
      const after = JSON.parse(readFileSync(join(migDir, 'memory.json'), 'utf8'));
      check('D20: migrated snapshot is written with schemaVersion 1', after.schemaVersion === 1);
    } finally { rmSync(migDir, { recursive: true, force: true }); }

    // --- Unsupported newer schema fails closed ---
    const newDir = mkdtempSync(join(tmpdir(), 'radarmatrix-memory-new-'));
    try {
      writeFileSync(join(newDir, 'memory.json'), JSON.stringify({ schemaVersion: 99, sequence: 0, records: [] }), 'utf8');
      check('D21: newer schemaVersion fails closed', throwsCode(() => durable.createDurableMemoryStore({ dataDir: newDir }), 'UNSUPPORTED_SCHEMA_VERSION'));
    } finally { rmSync(newDir, { recursive: true, force: true }); }

    // --- dataDir required ---
    check('D22: dataDir is required', throwsCode(() => durable.createFilePersistence({}), 'DATA_DIR_REQUIRED'));

    console.log(`\nDurable memory store tests: ${passed} passed, ${failed} failed`);
    return failed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
