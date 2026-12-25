/**
 * RADARMatrix Brand Studio Runtime Tests
 *
 * Validates:
 *  - the brand-studio runtime uses the DURABLE memory store (persistence
 *    across server restart, policy enforcement, append-only audit);
 *  - the live connection check for the model-provider integration reports the
 *    honest state (success, missing credentials, unreachable, error) and never
 *    leaks credentials;
 *  - the approval reason field is stored, audited, shown and optional.
 */
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const admin = require('../apps/mcp-server/src/runtime/admin-status.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');
const mp = require('../apps/mcp-server/src/runtime/model-provider.cjs');
const catalogue = require('../apps/mcp-server/src/runtime/integration-catalogue.cjs');

const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-brand-runtime-'));
process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
process.env.RADARMATRIX_MEMORY_DIR = join(dir, 'memory');
process.env.RADARMATRIX_DATA_FILE = join(dir, 'workspace.json');
const { createRuntime, createRequestHandler } = await import('../apps/brand-studio/server.mjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return e.code === code; }
}

function makeRequest(method, url, body = null, caller = 'approver_001') {
  const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': caller };
  return request;
}
function makeResponse() {
  return {
    statusCode: 0, headers: {}, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = body || ''; },
  };
}

const FAKE_KEY = 'sk-test-PLANTED-SECRET-9f8e7d6c5b4a';
const okFetch = async () => ({
  ok: true, status: 200,
  text: async () => JSON.stringify({ model: 'test-model', choices: [{ message: { content: 'pong' } }], usage: { total_tokens: 1 } }),
});
const failFetch = (status) => async () => ({ ok: false, status, text: async () => '{"error":"nope"}' });

export async function runAllTests() {
  try {
    // ================= Durable memory in the brand-studio runtime =================
    const runtime1 = await createRuntime();
    check('B1: createRuntime initializes the durable memory store', runtime1.memoryStore && runtime1.memoryStore.durable === true);
    check('B2: memory storage files are created on server start', existsSync(join(dir, 'memory', 'memory.json')) && existsSync(join(dir, 'memory', 'memory.audit.ndjson')));

    const handler1 = createRequestHandler(runtime1);

    // Write through the HTTP API
    const w1 = makeResponse();
    await handler1(makeRequest('POST', '/api/memory', { agentId: 'cza_of_rem', scope: 'founder', content: 'Founder principle: evidence before claims.', provenance: 'VERIFIED', verifiedBy: 'owner' }), w1);
    check('B3: POST /api/memory writes a founder record', w1.statusCode === 201 && JSON.parse(w1.body).data.scope === 'founder');

    const w2 = makeResponse();
    await handler1(makeRequest('POST', '/api/memory', { agentId: 'radarforge_engineering_orchestrator', scope: 'project', projectId: 'proj_a', content: 'Project A note.' }), w2);
    check('B4: POST /api/memory writes a project record', w2.statusCode === 201);

    // Policy enforcement through the API
    const w3 = makeResponse();
    await handler1(makeRequest('POST', '/api/memory', { agentId: 'irus_security_intelligence', scope: 'founder', content: 'Should be denied.' }), w3);
    check('B5: policy denies a security agent writing founder memory', w3.statusCode === 403 && JSON.parse(w3.body).error.code === 'PERMISSION_DENIED');

    const w4 = makeResponse();
    await handler1(makeRequest('POST', '/api/memory', { agentId: 'cza_of_rem', scope: 'founder', content: 'Unattributed verified claim.', provenance: 'VERIFIED' }), w4);
    check('B6: VERIFIED without verifiedBy is refused', w4.statusCode === 403 && JSON.parse(w4.body).error.code === 'VERIFICATION_ATTRIBUTION_REQUIRED');

    const w5 = makeResponse();
    await handler1(makeRequest('POST', '/api/memory', { agentId: 'runtime', scope: 'execution', content: 'exec trace' }), w5);
    check('B7: runtime actor may write execution history', w5.statusCode === 201);

    // Read through the API
    const r1 = makeResponse();
    await handler1(makeRequest('GET', '/api/memory?agentId=cza_of_rem&scope=founder'), r1);
    const r1body = JSON.parse(r1.body);
    check('B8: GET /api/memory returns the founder record with a trace', r1.statusCode === 200 && r1body.data.records.length === 1 && typeof r1body.data.trace.traceId === 'string');

    const r2 = makeResponse();
    await handler1(makeRequest('GET', '/api/memory?agentId=irus_security_intelligence&scope=founder'), r2);
    check('B9: security agent cannot read founder memory', r2.statusCode === 200 && JSON.parse(r2.body).data.records.length === 0);

    const r3 = makeResponse();
    await handler1(makeRequest('GET', '/api/memory?agentId=radarforge_engineering_orchestrator&scope=project&projectId=proj_b'), r3);
    check('B10: project memory is filtered by projectId', JSON.parse(r3.body).data.records.length === 0);

    // ================= Persistence across server restart =================
    const runtime2 = await createRuntime();
    const handler2 = createRequestHandler(runtime2);
    const r4 = makeResponse();
    await handler2(makeRequest('GET', '/api/memory?agentId=cza_of_rem&scope=founder'), r4);
    const r4body = JSON.parse(r4.body);
    check('B11: founder record survives a server restart', r4.statusCode === 200 && r4body.data.records.length === 1 && r4body.data.records[0].content === 'Founder principle: evidence before claims.');
    check('B12: record id and sequence survive the restart', r4body.data.records[0].id === 'mem_000001');

    const r5 = makeResponse();
    await handler2(makeRequest('GET', '/api/memory?agentId=radarforge_engineering_orchestrator&scope=project&projectId=proj_a'), r5);
    check('B13: project record survives a server restart', JSON.parse(r5.body).data.records.length === 1);

    // New writes continue the sequence after restart
    const w6 = makeResponse();
    await handler2(makeRequest('POST', '/api/memory', { agentId: 'cza_of_rem', scope: 'founder', content: 'Second founder note.' }), w6);
    check('B14: new write after restart gets the next sequence id', w6.statusCode === 201 && JSON.parse(w6.body).data.id === 'mem_000004');

    // ================= Audit of every read and write =================
    const events = runtime2.memoryStore.auditLog.list();
    check('B15: audit log records every read and write', events.some((e) => e.type === 'memory.write') && events.some((e) => e.type === 'memory.read'));
    check('B16: audit log records carry a trace id on reads', events.some((e) => e.type === 'memory.read' && typeof e.traceId === 'string'));

    // ================= Append-only audit records =================
    const w7 = makeResponse();
    await handler2(makeRequest('POST', '/api/memory', { agentId: 'runtime', scope: 'audit', content: 'Audit event: permission check.', provenance: 'VERIFIED', verifiedBy: 'runtime' }), w7);
    check('B17: runtime actor writes an audit-scope record', w7.statusCode === 201);
    const auditLines = readFileSync(join(dir, 'memory', 'memory.audit.ndjson'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    check('B18: audit-scope record is appended to the audit log file', auditLines.some((l) => l.content === 'Audit event: permission check.'));
    const auditCountBefore = auditLines.length;
    check('B19: save refuses a snapshot that drops an audit record', throwsCode(() => runtime2.memoryStore.persistence.save({ records: [], sequence: 0 }), 'AUDIT_APPEND_ONLY'));
    const auditCountAfter = readFileSync(join(dir, 'memory', 'memory.audit.ndjson'), 'utf8').trim().split('\n').filter(Boolean).length;
    check('B20: refused save leaves the audit log unchanged', auditCountAfter === auditCountBefore);
    const r6 = makeResponse();
    await handler2(makeRequest('GET', '/api/memory?agentId=irus_security_intelligence&scope=audit'), r6);
    check('B21: audit record is readable by the audit-policy agent after restart', JSON.parse(r6.body).data.records.some((r) => r.content === 'Audit event: permission check.'));

    // ================= Corrupt snapshot fails closed =================
    const badDir = join(dir, 'bad-memory');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, 'memory.json'), '{not json', 'utf8');
    const prevDir = process.env.RADARMATRIX_MEMORY_DIR;
    process.env.RADARMATRIX_MEMORY_DIR = badDir;
    let corruptThrew = false;
    try { await createRuntime(); } catch (e) { corruptThrew = e.code === 'CORRUPT_SNAPSHOT'; }
    process.env.RADARMATRIX_MEMORY_DIR = prevDir;
    check('B22: corrupt snapshot fails closed on server start', corruptThrew);

    // ================= Live connection check =================
    const cat = catalogue.loadCatalogue();
    const gatewayEnv = {
      RADARMATRIX_MODEL_GATEWAY_ENABLED: 'true',
      RADARMATRIX_MODEL_GATEWAY_MODE: 'staging',
      RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true',
      RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'groq',
    };
    const env = { ...gatewayEnv, GROQ_API_KEY: FAKE_KEY };
    const localEnv = { ...gatewayEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'ollama' };

    const okCheck = await mp.checkConnection({ env, fetchImpl: okFetch, catalogueData: cat, preferredProviderId: 'groq' });
    check('C1: successful check reports AVAILABLE', okCheck.available === true && okCheck.state === 'AVAILABLE' && okCheck.providerId === 'groq');
    check('C2: successful check reports latency and timestamp', typeof okCheck.latencyMs === 'number' && typeof okCheck.checkedAt === 'string');

    const noCreds = await mp.checkConnection({ env: localEnv, fetchImpl: okFetch, catalogueData: cat });
    check('C3: with no credentials the check uses a keyless provider and reports a real outcome', noCreds.available === true && noCreds.providerId !== null && noCreds.providerId !== 'groq');
    const noFetch = await mp.checkConnection({ env, fetchImpl: null, catalogueData: cat });
    check('C3b: a check that cannot run is never reported AVAILABLE', noFetch.available === false && noFetch.reason === 'NO_FETCH');

    const denied = { ...cat, records: cat.records.map((r) => (r.id === 'llm_openai_compatible_catalog' ? { ...r, authorizationState: 'UNAUTHORIZED_UNVERIFIED' } : r)) };
    const unauth = await mp.checkConnection({ env, fetchImpl: okFetch, catalogueData: denied });
    check('C4: unauthorized catalogue record reports NOT_AUTHORIZED', unauth.available === false && unauth.reason === 'NOT_AUTHORIZED');

    const unreachable = await mp.checkConnection({ env, fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); }, catalogueData: cat, preferredProviderId: 'groq' });
    check('C5: transport failure reports UNREACHABLE', unreachable.available === false && unreachable.reason === 'UNREACHABLE');

    const errCheck = await mp.checkConnection({ env, fetchImpl: failFetch(500), catalogueData: cat, preferredProviderId: 'groq' });
    check('C6: provider error status reports ERROR', errCheck.available === false && errCheck.reason === 'ERROR');

    const leakCheck = await mp.checkConnection({ env, fetchImpl: async () => { throw new Error(`boom ${FAKE_KEY}`); }, catalogueData: cat, preferredProviderId: 'groq' });
    check('C7: credential never appears in the check result', !JSON.stringify(leakCheck).includes(FAKE_KEY));

    // Admin status reflects the live check honestly
    const statusNoCheck = admin.buildAdminStatus({ liveChecks: {} });
    check('C8: without a live check the provider is not operational and says NOT_CHECKED', statusNoCheck.modelProvider.operational === false && statusNoCheck.modelProvider.liveCheck.ran === false && statusNoCheck.modelProvider.liveCheck.state === 'NOT_CHECKED');

    const statusOk = admin.buildAdminStatus({ liveChecks: { llm_openai_compatible_catalog: okCheck } });
    check('C9: a successful live check makes the provider operational', statusOk.modelProvider.operational === true && statusOk.modelProvider.connectionState === 'AVAILABLE');
    check('C10: the provider integration is shown operational in the integrations list', statusOk.integrations.find((i) => i.id === 'llm_openai_compatible_catalog').operational === true);

    const statusFail = admin.buildAdminStatus({ liveChecks: { llm_openai_compatible_catalog: errCheck } });
    check('C11: a failed live check keeps the provider non-operational with the real reason', statusFail.modelProvider.operational === false && statusFail.modelProvider.liveCheck.reason === 'ERROR');
    check('C12: no credential appears in the admin status payload', !JSON.stringify(statusOk).includes(FAKE_KEY) && !JSON.stringify(statusFail).includes(FAKE_KEY));

    // Endpoint: check-connection records the result in the status view
    const handler3 = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null });
    const cResp = makeResponse();
    await handler3(makeRequest('POST', '/api/admin/check-connection', {}), cResp);
    check('C13: POST /api/admin/check-connection returns a check result', cResp.statusCode === 200 && JSON.parse(cResp.body).success === true && typeof JSON.parse(cResp.body).data.available === 'boolean');
    const sResp = makeResponse();
    await handler3(makeRequest('GET', '/api/admin/status'), sResp);
    const sBody = JSON.parse(sResp.body);
    check('C14: admin status reflects that a live check ran', sBody.data.modelProvider.liveCheck.ran === true);

    // ================= Approval reason field =================
    const auditLog = eco.createAuditLog();
    const ledger = admin.createApprovalLedger({
      importRecords: [
        { id: 'skill-a', name: 'Skill A', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
        { id: 'skill-b', name: 'Skill B', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
        { id: 'skill-c', name: 'Skill C', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
      ],
      auditLog,
    });

    const approved = ledger.decide({ skillId: 'skill-a', decision: 'APPROVE', approverId: 'approver_001', reason: '  reviewed and safe  ' });
    check('R1: reason is stored with the decision (trimmed)', approved.decision.reason === 'reviewed and safe');
    check('R2: reason is included in the audit record', auditLog.list().some((e) => e.type === 'skill.approval.decided' && e.skillId === 'skill-a' && e.reason === 'reviewed and safe'));

    const rejected = ledger.decide({ skillId: 'skill-b', decision: 'REJECT', approverId: 'approver_001', reason: 'duplicate capability' });
    check('R3: reject reason is stored on the record', rejected.rejectionReason === 'duplicate capability' && rejected.decision.reason === 'duplicate capability');

    const noReason = ledger.decide({ skillId: 'skill-c', decision: 'APPROVE', approverId: 'approver_001' });
    check('R4: missing reason is stored as null, never invented', noReason.decision.reason === null);
    const blankReason = ledger.decide({ skillId: 'skill-c', decision: 'REJECT', approverId: 'approver_001', reason: '   ' });
    check('R5: blank reason is stored as null', blankReason.decision.reason === null);

    const statusWithDecisions = admin.buildAdminStatus({ approvalLedger: ledger });
    check('R6: decisions with reason are shown in the admin status', statusWithDecisions.approvalDecisions.some((d) => d.skillId === 'skill-a' && d.reason === 'reviewed and safe'));

    // Endpoint passes the reason through
    const ledger2 = admin.createApprovalLedger({ importRecords: [{ id: 'skill-x', name: 'Skill X', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' }] });
    const handler4 = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, approvalLedger: ledger2 });
    const aResp = makeResponse();
    await handler4(makeRequest('POST', '/api/admin/approvals', { skillId: 'skill-x', decision: 'APPROVE', reason: 'approved via UI' }), aResp);
    const aBody = JSON.parse(aResp.body);
    check('R7: endpoint stores the reason from the request body', aResp.statusCode === 200 && aBody.data.decision.reason === 'approved via UI');
    check('R8: endpoint still uses the caller identity as approver', aBody.data.decision.approverId === 'approver_001');

    console.log(`\nBrand Studio runtime tests: ${passed} passed, ${failed} failed`);
    return failed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
