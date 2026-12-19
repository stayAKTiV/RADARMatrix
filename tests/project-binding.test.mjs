/**
 * Project Binding System Tests
 *
 * Covers: project registration, lifecycle transitions, validation against
 * registries, capability profile generation, approval workflow, project
 * isolation (agent access), integration access, suspension/reactivation,
 * and audit completeness. Verifies that PROPOSED projects grant no access
 * and that activation requires owner approval.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createProjectBinding,
  validateProjectShape,
  canTransition,
  PROJECT_STATES,
  ProjectBindingError,
} = require('../apps/mcp-server/src/runtime/project-binding.cjs');

// Test fixture project.
const testProject = {
  id: 'radarsite',
  name: 'RADARSite',
  description: 'The RADARCharts official website',
  businessOwner: 'CZA OF REM',
  domain: 'web-presence',
  repositoryRefs: [
    { url: 'https://github.com/stayAKTiV/RADARSite', role: 'source' },
  ],
  environments: [
    { name: 'production', url: 'https://radarcharts.com' },
    { name: 'staging', url: 'https://staging.radarcharts.com' },
  ],
  infrastructureProviders: ['cloudflare'],
  requiredSkills: ['radar-master-agent'],
  requiredAgents: ['radarforge_engineering_orchestrator'],
  permittedIntegrations: ['github_readonly', 'cloudflare_workers_deploy'],
  modelRequirements: { default: 'BEST_CODING', fallback: 'LOWEST_COST' },
  knowledgeSources: ['project-docs', 'brand-guidelines'],
  securityProfile: { isolation: 'project', dataClassification: 'public' },
  deploymentPolicy: { requiresApproval: true, autoDeploy: false },
  testRequirements: { minCoverage: 80, requiredSuites: ['unit', 'integration'] },
};

function makeBinding(overrides = {}) {
  let current = new Date('2026-12-18T20:00:00.000Z').getTime();
  const clock = { now: () => new Date(current), advance: (ms) => { current += ms; } };
  const pb = createProjectBinding({ now: clock.now, initialProjects: [], ...overrides });
  return { pb, clock };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- shape validation -------------------------------------------------------------------------
  check('validateProjectShape accepts a valid project', () => {
    const errors = validateProjectShape({ ...testProject, status: 'PROPOSED' });
    assert.equal(errors.length, 0);
  });

  check('validateProjectShape rejects missing fields', () => {
    const errors = validateProjectShape({ id: 'test' });
    assert.ok(errors.length > 0);
    assert.ok(errors.some((e) => e.includes('missing required field')));
  });

  check('validateProjectShape rejects invalid id format', () => {
    const errors = validateProjectShape({ ...testProject, id: 'Invalid_ID', status: 'PROPOSED' });
    assert.ok(errors.some((e) => e.includes('kebab-case')));
  });

  // --- state machine ------------------------------------------------------------------------------
  check('canTransition allows legal project transitions', () => {
    assert.equal(canTransition('PROPOSED', 'VALIDATING'), true);
    assert.equal(canTransition('VALIDATING', 'PENDING_APPROVAL'), true);
    assert.equal(canTransition('PENDING_APPROVAL', 'ACTIVE'), true);
    assert.equal(canTransition('ACTIVE', 'SUSPENDED'), true);
  });

  check('canTransition rejects illegal project transitions', () => {
    assert.equal(canTransition('PROPOSED', 'ACTIVE'), false);
    assert.equal(canTransition('ACTIVE', 'PROPOSED'), false);
    assert.equal(canTransition('DEACTIVATED', 'ACTIVE'), false);
  });

  // --- registration --------------------------------------------------------------------------------
  check('register creates a PROPOSED project', () => {
    const { pb } = makeBinding();
    const project = pb.register(testProject);
    assert.equal(project.status, 'PROPOSED');
    assert.equal(project.id, 'radarsite');
    assert.ok(project.createdAt);
  });

  check('register rejects duplicate project ids', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    assert.throws(
      () => pb.register(testProject),
      (e) => e instanceof ProjectBindingError && e.code === 'DUPLICATE_PROJECT',
    );
  });

  check('register rejects invalid project shape', () => {
    const { pb } = makeBinding();
    assert.throws(
      () => pb.register({ id: 'incomplete' }),
      (e) => e.code === 'INVALID_PROJECT_SHAPE',
    );
  });

  // --- lifecycle: validation ------------------------------------------------------------------------
  check('transition PROPOSED → VALIDATING works', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    const result = pb.transition('radarsite', 'VALIDATING');
    assert.equal(result.status, 'VALIDATING');
  });

  check('validate produces a validation report', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    const report = pb.validate('radarsite');
    assert.ok(report.validatedAt);
    assert.ok('valid' in report);
    assert.ok('errors' in report);
    assert.ok('checks' in report);
  });

  check('validate rejects non-VALIDATING projects', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    assert.throws(
      () => pb.validate('radarsite'),
      (e) => e.code === 'INVALID_STATE',
    );
  });

  // --- capability profile -----------------------------------------------------------------------------
  check('generateCapabilityProfile requires validation first', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    // Not yet validated.
    assert.throws(
      () => pb.generateCapabilityProfile('radarsite'),
      (e) => e.code === 'NOT_VALIDATED',
    );
  });

  check('generateCapabilityProfile produces a profile after validation', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    const profile = pb.generateCapabilityProfile('radarsite');
    assert.equal(profile.projectId, 'radarsite');
    assert.ok(profile.capabilities);
    assert.ok(profile.isolationBoundary);
    assert.equal(profile.isolationBoundary, 'project:radarsite');
  });

  // --- approval workflow --------------------------------------------------------------------------------
  check('submitForApproval requires VALIDATING state', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    assert.throws(
      () => pb.submitForApproval('radarsite'),
      (e) => e.code === 'INVALID_STATE',
    );
  });

  check('submitForApproval requires passing validation', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    // Validation runs but may have errors depending on registry availability.
    // In test mode with no registries, skillIds/agentIds sets are empty,
    // so validation passes (checks are skipped when registries unavailable).
    pb.validate('radarsite');
    const result = pb.submitForApproval('radarsite');
    assert.equal(result.status, 'PENDING_APPROVAL');
  });

  check('approve activates a pending project', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.submitForApproval('radarsite');
    const result = pb.approve('radarsite', { approvedBy: 'founder', note: 'looks good' });
    assert.equal(result.status, 'ACTIVE');
    assert.equal(result.approval.approvedBy, 'founder');
  });

  check('approve requires an approver', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.submitForApproval('radarsite');
    assert.throws(
      () => pb.approve('radarsite', {}),
      (e) => e.code === 'APPROVER_REQUIRED',
    );
  });

  check('reject deactivates a pending project', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.submitForApproval('radarsite');
    const result = pb.reject('radarsite', { rejectedBy: 'founder', reason: 'not ready' });
    assert.equal(result.status, 'DEACTIVATED');
  });

  // --- full happy path --------------------------------------------------------------------------------------
  check('full workflow: register → validate → approve → active', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    const report = pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    const active = pb.approve('radarsite', { approvedBy: 'founder' });
    assert.equal(active.status, 'ACTIVE');
    assert.ok(active.capabilityProfile);
  });

  // --- project isolation --------------------------------------------------------------------------------------
  check('checkAgentAccess allows bound agents on active projects', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const access = pb.checkAgentAccess('radarsite', 'radarforge_engineering_orchestrator');
    assert.equal(access.allowed, true);
  });

  check('checkAgentAccess denies unbound agents', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const access = pb.checkAgentAccess('radarsite', 'some_unknown_agent');
    assert.equal(access.allowed, false);
    assert.equal(access.reason, 'agent_not_bound_to_project');
  });

  check('checkAgentAccess denies non-active projects', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    // Project is PROPOSED, not ACTIVE.
    const access = pb.checkAgentAccess('radarsite', 'radarforge_engineering_orchestrator');
    assert.equal(access.allowed, false);
    assert.equal(access.reason, 'project_proposed');
  });

  // --- integration access --------------------------------------------------------------------------------------
  check('checkIntegrationAccess allows permitted integrations on active projects', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const access = pb.checkIntegrationAccess('radarsite', 'github_readonly');
    assert.equal(access.allowed, true);
  });

  check('checkIntegrationAccess denies non-permitted integrations', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const access = pb.checkIntegrationAccess('radarsite', 'some_other_integration');
    assert.equal(access.allowed, false);
    assert.equal(access.reason, 'integration_not_permitted');
  });

  // --- suspension ------------------------------------------------------------------------------------------------
  check('suspend deactivates an active project', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const result = pb.suspend('radarsite', { reason: 'security review' });
    assert.equal(result.status, 'SUSPENDED');
  });

  check('reactivate restores a suspended project', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    pb.suspend('radarsite');
    const result = pb.reactivate('radarsite', { reason: 'review passed' });
    assert.equal(result.status, 'ACTIVE');
  });

  check('suspended projects deny agent access', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    pb.suspend('radarsite');
    const access = pb.checkAgentAccess('radarsite', 'radarforge_engineering_orchestrator');
    assert.equal(access.allowed, false);
    assert.equal(access.reason, 'project_suspended');
  });

  // --- listing and summary ----------------------------------------------------------------------------------------
  check('list filters by status', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    const proposed = pb.list({ status: 'PROPOSED' });
    assert.equal(proposed.length, 1);
    const active = pb.list({ status: 'ACTIVE' });
    assert.equal(active.length, 0);
  });

  check('summary reports accurate counts', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    const summary = pb.summary();
    assert.equal(summary.totalProjects, 1);
    assert.equal(summary.statusCounts.PROPOSED, 1);
  });

  // --- audit ---------------------------------------------------------------------------------------------------------
  check('audit log captures registration', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    const audit = pb.audit({ event: 'project_registered' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].projectId, 'radarsite');
  });

  check('audit log captures approval', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.transition('radarsite', 'VALIDATING');
    pb.validate('radarsite');
    pb.generateCapabilityProfile('radarsite');
    pb.submitForApproval('radarsite');
    pb.approve('radarsite', { approvedBy: 'founder' });
    const audit = pb.audit({ event: 'project_approved' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].approvedBy, 'founder');
  });

  check('audit filters by project', () => {
    const { pb } = makeBinding();
    pb.register(testProject);
    pb.register({ ...testProject, id: 'radarme', name: 'RADARMe' });
    const radarsiteAudit = pb.audit({ projectId: 'radarsite' });
    assert.ok(radarsiteAudit.every((e) => e.projectId === 'radarsite'));
  });

  return { passed, failed };
}
