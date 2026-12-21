/**
 * Integration Gateway Runtime Tests
 *
 * Covers: lifecycle state machine, honest connection state, health checks,
 * assignment management (project/department/agent), access enforcement,
 * revocation, disabling, and audit completeness. Verifies that a catalogue
 * record is never assumed operational and that credentials are never exposed.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createIntegrationGateway,
  catalogueToLifecycle,
  canTransition,
  INTEGRATION_STATES,
  IntegrationGatewayError,
} = require('../apps/mcp-server/src/runtime/integration-gateway.cjs');

// Minimal catalogue fixture for tests.
const testCatalogue = {
  categories: [
    { id: 'github_repository', label: 'GitHub Repository' },
    { id: 'cloudflare_infrastructure', label: 'Cloudflare Infrastructure' },
  ],
  records: [
    {
      id: 'github_readonly',
      provider: 'GitHub REST API',
      category: 'github_repository',
      discoveryState: 'DISCOVERED',
      adapterImplemented: true,
      adapter: 'github-readonly',
      supportedActions: ['read_repo', 'list_issues'],
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      auth: { type: 'oauth', envVars: ['GITHUB_TOKEN'] },
      permissionScope: 'read-only',
      authorizationState: 'UNAUTHORIZED_UNVERIFIED',
      connectionState: 'UNKNOWN',
      errorHandling: {},
      rateLimits: { requestsPerHour: 5000 },
      testCoverage: ['unit'],
    },
    {
      id: 'cloudflare_workers',
      provider: 'Cloudflare Workers',
      category: 'cloudflare_infrastructure',
      discoveryState: 'DISCOVERED',
      adapterImplemented: true,
      adapter: 'wrangler',
      supportedActions: ['deploy'],
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      auth: { type: 'api_token', envVars: ['CLOUDFLARE_API_TOKEN'] },
      permissionScope: 'deploy',
      authorizationState: 'AUTHORIZED_VERIFIED',
      connectionState: 'AVAILABLE',
      errorHandling: {},
      rateLimits: null,
      testCoverage: ['unit'],
    },
    {
      id: 'unimplemented_thing',
      provider: 'Unimplemented API',
      category: 'github_repository',
      discoveryState: 'NOT_IMPLEMENTED',
      adapterImplemented: false,
      adapter: null,
      supportedActions: [],
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      auth: { type: 'none', envVars: [] },
      permissionScope: 'none',
      authorizationState: 'UNAUTHORIZED_UNVERIFIED',
      connectionState: 'UNKNOWN',
      errorHandling: {},
      rateLimits: null,
      testCoverage: [],
    },
  ],
};

function makeGateway(overrides = {}) {
  let current = new Date('2026-12-18T20:00:00.000Z').getTime();
  const clock = { now: () => new Date(current), advance: (ms) => { current += ms; } };
  const gw = createIntegrationGateway({ catalogueData: testCatalogue, now: clock.now, env: {}, verifyApproval: async (token) => ({ valid: token === 'signed-approval' }), ...overrides });
  return { gw, clock };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- catalogue to lifecycle mapping -----------------------------------------
  check('catalogueToLifecycle maps unauthorized to AUTHENTICATION_REQUIRED', () => {
    const record = testCatalogue.records[0];
    assert.equal(catalogueToLifecycle(record), 'AUTHENTICATION_REQUIRED');
  });

  check('catalogueToLifecycle maps authorized+available to AVAILABLE', () => {
    const record = testCatalogue.records[1];
    assert.equal(catalogueToLifecycle(record), 'AVAILABLE');
  });

  check('catalogueToLifecycle maps unimplemented to DISCOVERED', () => {
    const record = testCatalogue.records[2];
    assert.equal(catalogueToLifecycle(record), 'DISCOVERED');
  });

  // --- state machine -----------------------------------------------------------
  check('canTransition allows legal transitions', () => {
    assert.equal(canTransition('DISCOVERED', 'ADAPTER_IMPLEMENTED'), true);
    assert.equal(canTransition('AUTHORIZED', 'CONNECTION_TESTED'), true);
    assert.equal(canTransition('AVAILABLE', 'DEGRADED'), true);
  });

  check('canTransition rejects illegal transitions', () => {
    assert.equal(canTransition('DISCOVERED', 'AVAILABLE'), false);
    assert.equal(canTransition('REVOKED', 'AVAILABLE'), false);
    assert.equal(canTransition('COMPLETED' in INTEGRATION_STATES ? 'AVAILABLE' : 'DISCOVERED', 'DISCOVERED'), false);
  });

  // --- gateway initialization --------------------------------------------------
  check('gateway initializes all catalogue records', () => {
    const { gw } = makeGateway();
    const records = gw.list();
    assert.equal(records.length, 3);
    const summary = gw.summary();
    assert.equal(summary.totalIntegrations, 3);
  });

  check('gateway exposes action metadata without claiming an execution dispatcher', () => {
    const { gw } = makeGateway();
    const github = gw.getRecord('github_readonly');
    assert.equal(github.adapter, 'github-readonly');
    assert.deepEqual(github.supportedActions, ['read_repo', 'list_issues']);
    assert.equal(github.executionReady, false);
    assert.equal(github.executionReason, 'NO_ADAPTER_REGISTERED');
  });

  check('gateway maps initial lifecycle states correctly', () => {
    const { gw } = makeGateway();
    const github = gw.getRecord('github_readonly');
    assert.equal(github.lifecycleState, 'AUTHENTICATION_REQUIRED');
    const cloudflare = gw.getRecord('cloudflare_workers');
    assert.equal(cloudflare.lifecycleState, 'AVAILABLE');
    const unimpl = gw.getRecord('unimplemented_thing');
    assert.equal(unimpl.lifecycleState, 'DISCOVERED');
  });

  // --- honest connection state --------------------------------------------------
  check('connection state starts UNKNOWN for unauthorized records', () => {
    const { gw } = makeGateway();
    const github = gw.getRecord('github_readonly');
    assert.equal(github.connectionState, 'UNKNOWN');
  });

  // --- health checks -------------------------------------------------------------
  check('recordHealthCheck updates connection state honestly', () => {
    const { gw } = makeGateway();
    // Cloudflare starts AVAILABLE; a failed check should mark it UNAVAILABLE.
    const result = gw.recordHealthCheck('cloudflare_workers', { available: false, latencyMs: 5000, detail: 'connection refused' });
    assert.equal(result.connectionState, 'UNAVAILABLE');
    assert.equal(result.lastHealthResult.available, false);
  });

  check('recordHealthCheck marks AVAILABLE on success', () => {
    const { gw } = makeGateway();
    const result = gw.recordHealthCheck('cloudflare_workers', { available: true, latencyMs: 120 });
    assert.equal(result.connectionState, 'AVAILABLE');
    assert.equal(result.lastHealthResult.available, true);
  });

  check('health check records audit event', () => {
    const { gw } = makeGateway();
    gw.recordHealthCheck('cloudflare_workers', { available: true });
    const audit = gw.audit({ integrationId: 'cloudflare_workers', event: 'health_check' });
    assert.ok(audit.length >= 1);
  });

  // --- state transitions ----------------------------------------------------------
  check('transition validates legal transitions', () => {
    const { gw } = makeGateway();
    // DISCOVERED → ADAPTER_IMPLEMENTED is legal.
    const result = gw.transition('unimplemented_thing', 'ADAPTER_IMPLEMENTED', { reason: 'adapter built' });
    assert.equal(result.lifecycleState, 'ADAPTER_IMPLEMENTED');
  });

  check('transition rejects illegal transitions', () => {
    const { gw } = makeGateway();
    assert.throws(
      () => gw.transition('unimplemented_thing', 'AVAILABLE'),
      (e) => e instanceof IntegrationGatewayError && e.code === 'INVALID_TRANSITION',
    );
  });

  // --- server-side action dispatcher -------------------------------------------
  await checkAsync('action dispatch fails closed without a registered adapter', async () => {
    const { gw } = makeGateway();
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', {}, { type: 'project', targetId: 'radarsite' }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'ADAPTER_NOT_REGISTERED' && error.status === 503,
    );
  });

  await checkAsync('action dispatch requires an exact project assignment and scopes', async () => {
    const { gw } = makeGateway();
    gw.registerAdapter('cloudflare_workers', {
      actions: ['deploy'],
      requiredScopes: { deploy: ['deploy'] },
      execute: async () => ({ ok: true }),
    });
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', {}, { type: 'project', targetId: 'radarsite' }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'ASSIGNMENT_REQUIRED',
    );
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite', scopes: ['read'] });
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', {}, { type: 'project', targetId: 'radarsite' }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'SCOPE_DENIED',
    );
  });

  await checkAsync('registered adapters still require verified provider authorization', async () => {
    const { gw } = makeGateway();
    gw.registerAdapter('github_readonly', {
      actions: ['read_repo'],
      execute: async () => ({ ok: true }),
    });
    await assert.rejects(
      gw.executeAction('github_readonly', 'read_repo', {}, { type: 'project', targetId: 'radarsite' }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'AUTHORIZATION_UNVERIFIED',
    );
  });

  await checkAsync('write action remains blocked when no server approval verifier exists', async () => {
    const { gw } = makeGateway({ verifyApproval: null });
    gw.registerAdapter('cloudflare_workers', {
      actions: ['deploy'],
      writeActions: ['deploy'],
      execute: async () => ({ ok: true }),
    });
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite', scopes: ['deploy'] });
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', {}, {
        type: 'project', targetId: 'radarsite', approvalToken: 'unverifiable-token',
      }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'APPROVAL_REQUIRED',
    );
  });

  await checkAsync('write actions require a server-verifiable approval token and audit execution', async () => {
    const { gw } = makeGateway();
    let receivedContext;
    gw.registerAdapter('cloudflare_workers', {
      actions: ['deploy'],
      requiredScopes: { deploy: ['deploy'] },
      writeActions: ['deploy'],
      execute: async (_action, input, context) => {
        receivedContext = context;
        return { deployment: input.environment };
      },
    });
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite', scopes: ['deploy'] });
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', { environment: 'staging' }, { type: 'project', targetId: 'radarsite' }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'APPROVAL_REQUIRED',
    );
    await assert.rejects(
      gw.executeAction('cloudflare_workers', 'deploy', { environment: 'staging' }, {
        type: 'project', targetId: 'radarsite', actorId: 'founder', approvalToken: 'forged-token',
      }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'APPROVAL_INVALID',
    );
    const result = await gw.executeAction('cloudflare_workers', 'deploy', { environment: 'staging' }, {
      type: 'project', targetId: 'radarsite', actorId: 'founder', approvalToken: 'signed-approval',
    });
    assert.equal(result.result.deployment, 'staging');
    assert.equal(receivedContext.actorId, 'founder');
    assert.deepEqual(receivedContext.credentialRefs, ['CLOUDFLARE_API_TOKEN']);
    assert.equal(Object.hasOwn(receivedContext, 'credentialValue'), false);
    assert.equal(gw.audit({ integrationId: 'cloudflare_workers', event: 'action_executed' }).length, 1);
  });

  await checkAsync('adapter cannot register actions absent from the catalogue', async () => {
    const { gw } = makeGateway();
    assert.throws(
      () => gw.registerAdapter('cloudflare_workers', { actions: ['delete_everything'], execute: async () => ({}) }),
      (error) => error instanceof IntegrationGatewayError && error.code === 'UNDECLARED_ACTION',
    );
  });

  // --- assignments ----------------------------------------------------------------
  check('assign grants a capability reference to a project', () => {
    const { gw } = makeGateway();
    const result = gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite', scopes: ['deploy'] });
    assert.equal(result.type, 'project');
    assert.equal(result.targetId, 'radarsite');
    assert.deepEqual(result.scopes, ['deploy']);
  });

  check('assign rejects revoked integrations', () => {
    const { gw } = makeGateway();
    gw.revoke('cloudflare_workers', { reason: 'security' });
    assert.throws(
      () => gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite' }),
      (e) => e.code === 'INTEGRATION_NOT_USABLE',
    );
  });

  check('unassign removes an assignment', () => {
    const { gw } = makeGateway();
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    gw.unassign('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    const assignments = gw.listAssignments({ integrationId: 'cloudflare_workers' });
    assert.equal(assignments.length, 0);
  });

  check('listAssignments filters by target', () => {
    const { gw } = makeGateway();
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarme' });
    gw.assign('cloudflare_workers', { type: 'agent', targetId: 'radarforge_engineering_orchestrator' });
    const projectAssignments = gw.listAssignments({ type: 'project' });
    assert.equal(projectAssignments.length, 2);
    const radarsiteOnly = gw.listAssignments({ targetId: 'radarsite' });
    assert.equal(radarsiteOnly.length, 1);
  });

  // --- access enforcement -----------------------------------------------------------
  check('checkAccess allows available+assigned integrations', () => {
    const { gw } = makeGateway();
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite', scopes: ['deploy'] });
    const access = gw.checkAccess('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    assert.equal(access.allowed, true);
    assert.deepEqual(access.assignment.scopes, ['deploy']);
    // Credential refs are env-var names only, never values.
    assert.deepEqual(access.credentialRefs, ['CLOUDFLARE_API_TOKEN']);
  });

  check('checkAccess denies unassigned targets', () => {
    const { gw } = makeGateway();
    const access = gw.checkAccess('cloudflare_workers', { type: 'project', targetId: 'unknown-project' });
    assert.equal(access.allowed, false);
    assert.equal(access.reason, 'no_assignment');
  });

  check('checkAccess denies unavailable integrations', () => {
    const { gw } = makeGateway();
    gw.recordHealthCheck('cloudflare_workers', { available: false });
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    const access = gw.checkAccess('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    assert.equal(access.allowed, false);
    assert.ok(access.reason.includes('unavailable'));
  });

  check('checkAccess denies non-available lifecycle states', () => {
    const { gw } = makeGateway();
    // github_readonly is AUTHENTICATION_REQUIRED — not AVAILABLE.
    const access = gw.checkAccess('github_readonly', { type: 'project', targetId: 'radarsite' });
    assert.equal(access.allowed, false);
    assert.ok(access.reason.includes('not_available'));
  });

  // --- revocation ---------------------------------------------------------------------
  check('revoke removes all assignments', () => {
    const { gw } = makeGateway();
    gw.assign('cloudflare_workers', { type: 'project', targetId: 'radarsite' });
    gw.assign('cloudflare_workers', { type: 'agent', targetId: 'some_agent' });
    gw.revoke('cloudflare_workers', { reason: 'compromised' });
    const assignments = gw.listAssignments({ integrationId: 'cloudflare_workers' });
    assert.equal(assignments.length, 0);
    const rec = gw.getRecord('cloudflare_workers');
    assert.equal(rec.lifecycleState, 'REVOKED');
  });

  check('revoke records audit event', () => {
    const { gw } = makeGateway();
    gw.revoke('cloudflare_workers', { reason: 'test', revokedBy: 'founder' });
    const audit = gw.audit({ event: 'integration_revoked' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].revokedBy, 'founder');
  });

  // --- disable / enable ------------------------------------------------------------------
  check('disable moves integration to DISABLED', () => {
    const { gw } = makeGateway();
    const result = gw.disable('cloudflare_workers', { reason: 'maintenance' });
    assert.equal(result.lifecycleState, 'DISABLED');
  });

  check('enable restores a disabled integration to DISCOVERED', () => {
    const { gw } = makeGateway();
    gw.disable('cloudflare_workers');
    const result = gw.enable('cloudflare_workers');
    assert.equal(result.lifecycleState, 'DISCOVERED');
  });

  check('enable rejects non-disabled integrations', () => {
    const { gw } = makeGateway();
    assert.throws(
      () => gw.enable('cloudflare_workers'),
      (e) => e.code === 'INVALID_STATE',
    );
  });

  // --- filtering ---------------------------------------------------------------------------
  check('list filters by category', () => {
    const { gw } = makeGateway();
    const githubRecords = gw.list({ category: 'github_repository' });
    assert.equal(githubRecords.length, 2);
  });

  check('list filters by lifecycle state', () => {
    const { gw } = makeGateway();
    const available = gw.list({ state: 'AVAILABLE' });
    assert.equal(available.length, 1);
    assert.equal(available[0].id, 'cloudflare_workers');
  });

  // --- audit completeness ---------------------------------------------------------------------
  check('audit log captures initialization', () => {
    const { gw } = makeGateway();
    const audit = gw.audit({ event: 'gateway_initialized' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].recordCount, 3);
  });

  check('audit log captures all state transitions', () => {
    const { gw } = makeGateway();
    gw.transition('unimplemented_thing', 'ADAPTER_IMPLEMENTED');
    gw.transition('unimplemented_thing', 'AUTHENTICATION_REQUIRED');
    const audit = gw.audit({ event: 'state_transition', integrationId: 'unimplemented_thing' });
    assert.equal(audit.length, 2);
  });

  // --- summary ------------------------------------------------------------------------------------
  check('summary reports accurate state counts', () => {
    const { gw } = makeGateway();
    const summary = gw.summary();
    assert.equal(summary.totalIntegrations, 3);
    assert.equal(summary.stateCounts.AUTHENTICATION_REQUIRED, 1);
    assert.equal(summary.stateCounts.AVAILABLE, 1);
    assert.equal(summary.stateCounts.DISCOVERED, 1);
  });

  return { passed, failed };
}
