/**
 * RADARMatrix Admin Status Data Layer Tests
 *
 * Validates the read-only admin view of the agent ecosystem:
 *  - payload shape from the canonical sources;
 *  - PROPOSED agents are never shown operational;
 *  - integrations are not operational by default (connection UNKNOWN);
 *  - discovery is separate from authorization;
 *  - pending approvals derived from skill-import records;
 *  - the /api/admin/status endpoint returns the same data.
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

function makeRequest(method, url) {
  const request = Readable.from([]);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'viewer_000' };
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
  const status = admin.buildAdminStatus();
  const registry = eco.loadAgentRegistry();

  // --- Shape ---
  check('S1: payload has agents, skills, integrations, pendingApprovals, summary', ['agents', 'skills', 'integrations', 'pendingApprovals', 'summary'].every((k) => k in status));
  check('S2: agent count matches the canonical registry', status.agents.length === registry.agents.length);
  check('S3: every agent carries its registry status', status.agents.every((a) => typeof a.status === 'string' && a.status.length > 0));
  check('S4: every agent carries validation result', status.agents.every((a) => a.validation && typeof a.validation.valid === 'boolean'));
  check('S5: skills carry validation status', status.skills.length > 0 && status.skills.every((s) => typeof s.validationStatus === 'string'));

  // --- Honesty: PROPOSED agents not operational ---
  const proposed = status.agents.filter((a) => a.status === 'PROPOSED');
  check('S6: PROPOSED agents are present and stay PROPOSED', proposed.length === 10);
  check('S7: no agent is reported VERIFIED', status.agents.every((a) => a.status !== 'VERIFIED'));

  // --- Integrations: discovery separate from authorization, not operational by default ---
  check('S8: no integration is operational by default', status.integrations.every((i) => i.operational === false));
  check('S9: connection state is UNKNOWN or UNAVAILABLE, never AVAILABLE', status.integrations.every((i) => i.connectionState !== 'AVAILABLE'));
  check('S10: discovery state and authorization state are separate fields', status.integrations.every((i) => 'discoveryState' in i && 'authorizationState' in i));
  check('S11: non-operational integrations carry reasons', status.integrations.every((i) => Array.isArray(i.reasons) && i.reasons.length > 0));
  check('S12: auth exposes env-var names only', status.integrations.every((i) => i.authEnvVars.every((n) => /^[A-Z0-9_]+$/.test(n))));

  // --- Live check override ---
  const withLive = admin.integrationStatuses({ liveChecks: { github_readonly: { available: false } } });
  check('S13: unavailable live check keeps integration non-operational', withLive.find((i) => i.id === 'github_readonly').operational === false);

  // --- Pending approvals ---
  check('S14: no pending approvals when no import records are supplied', status.pendingApprovals.length === 0);
  const approvals = admin.pendingApprovals({ importRecords: [
    { id: 'demo-skill', name: 'Demo Skill', lifecycle: 'VALIDATED', validationStatus: 'VALIDATED' },
    { id: 'active-skill', name: 'Active Skill', lifecycle: 'ACTIVE', validationStatus: 'VALIDATED' },
  ] });
  check('S15: pending approvals list VALIDATED skills awaiting activation', approvals.length === 1 && approvals[0].skillId === 'demo-skill' && approvals[0].action === 'ACTIVATE');
  check('S16: ACTIVE skills are not listed as pending', !approvals.some((a) => a.skillId === 'active-skill'));

  // --- Endpoint ---
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null });
  const response = makeResponse();
  await handler(makeRequest('GET', '/api/admin/status'), response);
  check('S17: GET /api/admin/status returns 200', response.statusCode === 200);
  const body = JSON.parse(response.body);
  check('S18: endpoint returns the admin status payload', body.success === true && body.data.agents.length === registry.agents.length);
  check('S19: endpoint reports zero operational integrations', body.data.summary.integrationsOperational === 0);

  console.log(`\nAdmin status tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
