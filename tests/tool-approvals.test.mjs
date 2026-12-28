/**
 * RADARMatrix governed tool-approval tests.
 *
 * Verifies the authority side of radar.browser_automation:
 *  - a request is validated against the tool contract and recorded as pending;
 *  - invalid actions / URLs / missing tabId are rejected;
 *  - only an explicit approval allows completion;
 *  - a denied or expired request cannot be completed;
 *  - completion is recorded once and cannot be replayed.
 */
import assert from 'node:assert/strict';
import {
  createToolApprovalStore,
  validateToolRequest,
  ToolApprovalError,
} from '../apps/matrix-api/tool-approvals.mjs';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (error) { return error instanceof ToolApprovalError && error.code === code; }
}

// --- contract validation ---
check('V1: accepts a valid tabs.list request', validateToolRequest('radar.browser_automation', { action: 'browser.tabs.list' }).action === 'browser.tabs.list');
check('V2: rejects an unknown action', throwsCode(() => validateToolRequest('radar.browser_automation', { action: 'browser.delete_everything' }), 'INVALID_ACTION'));
check('V3: rejects a non-http URL', throwsCode(() => validateToolRequest('radar.browser_automation', { action: 'browser.tab.open', url: 'file:///etc/passwd' }), 'INVALID_URL'));
check('V4: rejects navigate without tabId', throwsCode(() => validateToolRequest('radar.browser_automation', { action: 'browser.navigate', url: 'https://example.com' }), 'INVALID_TAB'));
check('V5: rejects evaluate without expression', throwsCode(() => validateToolRequest('radar.browser_automation', { action: 'browser.evaluate', tabId: 't1' }), 'INVALID_EXPRESSION'));
check('V6: rejects an unknown tool', throwsCode(() => validateToolRequest('radar.nope', { action: 'x' }), 'UNKNOWN_TOOL'));

// --- approval lifecycle ---
let clock = Date.parse('2026-12-28T12:00:00Z');
const store = createToolApprovalStore({ now: () => clock, ttlMs: 60_000 });

const pending = store.request({
  tool: 'radar.browser_automation',
  params: { action: 'browser.screenshot', tabId: 'tab-1' },
  workspaceId: 'w_dev',
});
check('A1: request is recorded as pending and not executed', pending.status === 'pending' && pending.approvalRequired === true);
check('A2: request carries the validated params', pending.params.tabId === 'tab-1' && pending.params.action === 'browser.screenshot');
check('A3: an unapproved request cannot be completed', throwsCode(() => store.complete(pending.id, { ok: true }), 'APPROVAL_NOT_APPROVED'));

const approved = store.decide(pending.id, { decision: 'approve', approverId: 'founder' });
check('A4: approval moves the record to approved', approved.status === 'approved' && approved.decidedBy === 'founder');
check('A5: a decided record cannot be decided again', throwsCode(() => store.decide(pending.id, { decision: 'deny', approverId: 'founder' }), 'APPROVAL_NOT_PENDING'));

const completed = store.complete(pending.id, { ok: true, summary: 'screenshot captured' });
check('A6: completion records the outcome and closes the record', completed.status === 'executed' && completed.execution.ok === true);
check('A7: completion cannot be replayed', throwsCode(() => store.complete(pending.id, { ok: true }), 'ALREADY_COMPLETED'));

const denied = store.request({ tool: 'radar.browser_automation', params: { action: 'browser.tabs.list' } });
store.decide(denied.id, { decision: 'deny', approverId: 'founder' });
check('A8: a denied request cannot be completed', throwsCode(() => store.complete(denied.id, { ok: true }), 'APPROVAL_NOT_APPROVED'));

const expiring = store.request({ tool: 'radar.browser_automation', params: { action: 'browser.tabs.list' } });
clock += 120_000;
check('A9: an expired request reports expired', store.get(expiring.id).status === 'expired');
check('A10: an expired request cannot be approved', throwsCode(() => store.decide(expiring.id, { decision: 'approve', approverId: 'founder' }), 'APPROVAL_NOT_PENDING'));

check('A11: an unknown approval id is a 404', throwsCode(() => store.decide('approval_missing', { decision: 'approve', approverId: 'founder' }), 'APPROVAL_NOT_FOUND'));
check('A12: an approver identity is required', throwsCode(() => store.decide(store.request({ tool: 'radar.browser_automation', params: { action: 'browser.tabs.list' } }).id, { decision: 'approve', approverId: '' }), 'APPROVER_REQUIRED'));

// --- durable persistence ---
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'radar-approvals-'));
const durable = createToolApprovalStore({ dataDir: dir });
const persisted = durable.request({ tool: 'radar.browser_automation', params: { action: 'browser.screenshot', tabId: 'tab-9' } });
durable.decide(persisted.id, { decision: 'approve', approverId: 'founder' });
durable.complete(persisted.id, { ok: true, summary: 'done' });

const reopened = createToolApprovalStore({ dataDir: dir });
const reloaded = reopened.get(persisted.id);
check('P1: a record survives a store restart', reloaded && reloaded.status === 'executed');
check('P2: the persisted record keeps its params and outcome', reloaded.params.tabId === 'tab-9' && reloaded.execution.ok === true);
check('P3: a reloaded record cannot be completed again', throwsCode(() => reopened.complete(persisted.id, { ok: true }), 'ALREADY_COMPLETED'));

const pendingDurable = reopened.request({ tool: 'radar.browser_automation', params: { action: 'browser.tabs.list' } });
const reopenedAgain = createToolApprovalStore({ dataDir: dir });
check('P4: a pending request survives a restart and can still be decided', reopenedAgain.get(pendingDurable.id).status === 'pending' && reopenedAgain.decide(pendingDurable.id, { decision: 'deny', approverId: 'founder' }).status === 'denied');

writeFileSync(join(dir, 'tool-approvals.json'), '{not json', 'utf8');
let corruptCode = null;
try { createToolApprovalStore({ dataDir: dir }); } catch (error) { corruptCode = error.code; }
check('P5: a corrupt snapshot fails closed', corruptCode === 'CORRUPT_APPROVAL_SNAPSHOT');
rmSync(dir, { recursive: true, force: true });

console.log(`\nTool approval tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
