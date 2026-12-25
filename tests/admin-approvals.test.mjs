/**
 * RADARMatrix Admin Approval Action Tests
 *
 * Validates that pending skill approvals are actionable from the admin view:
 *  - approve moves a VALIDATED skill to ACTIVE through the skill-import gate;
 *  - reject records a REJECTED decision;
 *  - an unauthorized caller (no approver identity) is refused;
 *  - the decision is audited;
 *  - the admin status reflects the new state;
 *  - the POST /api/admin/approvals endpoint uses the caller identity.
 */
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
const require = createRequire(import.meta.url);
const admin = require('../apps/mcp-server/src/runtime/admin-status.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return e.code === code; }
}

const RECORDS = [
  { id: 'skill-a', name: 'Skill A', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
  { id: 'skill-b', name: 'Skill B', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
  { id: 'skill-c', name: 'Skill C', lifecycle: 'VALIDATED', validationStatus: 'INVALID' },
];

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

export async function runAllTests() {
  const auditLog = eco.createAuditLog();
  const ledger = admin.createApprovalLedger({ importRecords: RECORDS, auditLog });

  // --- Pending list ---
  check('P1: pending approvals list the VALIDATED records', ledger.pending().length === 3);

  // --- Authorization required ---
  check('P2: decision without an approver is refused', throwsCode(() => ledger.decide({ skillId: 'skill-a', decision: 'APPROVE' }), 'APPROVAL_REQUIRED'));
  check('P3: decision with an empty approver is refused', throwsCode(() => ledger.decide({ skillId: 'skill-a', decision: 'APPROVE', approverId: '  ' }), 'APPROVAL_REQUIRED'));
  check('P4: invalid decision is refused', throwsCode(() => ledger.decide({ skillId: 'skill-a', decision: 'MAYBE', approverId: 'approver_001' }), 'INVALID_DECISION'));
  check('P5: unknown skill is refused', throwsCode(() => ledger.decide({ skillId: 'nope', decision: 'APPROVE', approverId: 'approver_001' }), 'UNKNOWN_SKILL'));

  // --- Approve ---
  const approved = ledger.decide({ skillId: 'skill-a', decision: 'APPROVE', approverId: 'approver_001' });
  check('P6: approve moves the skill to ACTIVE through the skill-import gate', approved.lifecycle === 'ACTIVE' && approved.activatedBy === 'approver_001');
  check('P7: an INVALID skill cannot be approved', throwsCode(() => ledger.decide({ skillId: 'skill-c', decision: 'APPROVE', approverId: 'approver_001' }), 'NOT_VALIDATED'));

  // --- Reject ---
  const rejected = ledger.decide({ skillId: 'skill-b', decision: 'REJECT', approverId: 'approver_001', reason: 'not needed' });
  check('P8: reject records a REJECTED decision', rejected.lifecycle === 'REJECTED' && rejected.rejectedBy === 'approver_001' && rejected.rejectionReason === 'not needed');

  // --- Audit ---
  const events = auditLog.list().filter((e) => e.type === 'skill.approval.decided');
  check('P9: approve decision is audited', events.some((e) => e.skillId === 'skill-a' && e.decision === 'APPROVE' && e.approverId === 'approver_001'));
  check('P10: reject decision is audited', events.some((e) => e.skillId === 'skill-b' && e.decision === 'REJECT'));

  // --- Status reflects the new state ---
  const status = admin.buildAdminStatus({ approvalLedger: ledger });
  check('P11: approved skill is no longer pending', !status.pendingApprovals.some((p) => p.skillId === 'skill-a'));
  check('P12: rejected skill is no longer pending', !status.pendingApprovals.some((p) => p.skillId === 'skill-b'));
  check('P13: remaining pending approval is still listed', status.pendingApprovals.some((p) => p.skillId === 'skill-c'));

  // --- Endpoint ---
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null, approvalLedger: ledger });
  const response = makeResponse();
  await handler(makeRequest('POST', '/api/admin/approvals', { skillId: 'skill-c', decision: 'APPROVE' }), response);
  check('P14: endpoint refuses approval of an INVALID skill', response.statusCode === 409 && JSON.parse(response.body).success === false);

  const response2 = makeResponse();
  await handler(makeRequest('POST', '/api/admin/approvals', { skillId: 'skill-a', decision: 'REJECT' }, 'approver_002'), response2);
  check('P15: endpoint deactivates an ACTIVE skill on REJECT using the caller identity', response2.statusCode === 200 && JSON.parse(response2.body).data.lifecycle === 'INACTIVE' && JSON.parse(response2.body).data.deactivatedBy === 'approver_002');

  const response3 = makeResponse();
  await handler(makeRequest('GET', '/api/admin/status'), response3);
  const body3 = JSON.parse(response3.body);
  check('P16: admin status endpoint reflects the decision', response3.statusCode === 200 && body3.data.pendingApprovals.length === 1);

  console.log(`\nAdmin approval tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
