/**
 * RADARMatrix Project Intelligence Tests
 *
 * Verifies the read-only project intelligence service:
 *   - all 10 registered projects are retrievable
 *   - search by name, domain, classification and repository
 *   - repository verification states are retained and unverified repos are
 *     never presented as confirmed
 *   - evidence-gated delivery states (no promotion without evidence)
 *   - project-to-agent relationships resolve; missing coverage is reported
 *   - duplicate repository bindings and invalid references are detected
 *   - task routing escalates when no qualified agent exists
 *   - the authenticated Control Centre API serves project data, rejects
 *     mutations and refuses cross-workspace access
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const pi = require('../apps/mcp-server/src/runtime/project-intelligence.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

// Environment is configured inside runAllTests so importing this module does
// not leak env vars into other suites in the shared test runner process.
let createRuntime = null;
let createRequestHandler = null;

function makeRequest(method, url, body = null, headers = {}) {
  const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  request.method = method;
  request.url = url;
  request.headers = { 'x-radarmatrix-caller-id': 'approver_001', ...headers };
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
  const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-project-intel-'));
  const savedEnv = {
    RADARMATRIX_RUNTIME_MODE: process.env.RADARMATRIX_RUNTIME_MODE,
    RADARMATRIX_NO_LISTEN: process.env.RADARMATRIX_NO_LISTEN,
    RADARMATRIX_MEMORY_DIR: process.env.RADARMATRIX_MEMORY_DIR,
    RADARMATRIX_DATA_FILE: process.env.RADARMATRIX_DATA_FILE,
  };
  process.env.RADARMATRIX_RUNTIME_MODE = 'development';
  process.env.RADARMATRIX_NO_LISTEN = '1';
  process.env.RADARMATRIX_MEMORY_DIR = join(dir, 'memory');
  process.env.RADARMATRIX_DATA_FILE = join(dir, 'workspace.json');
  const serverModule = await import('../apps/brand-studio/server.mjs');
  createRuntime = serverModule.createRuntime;
  createRequestHandler = serverModule.createRequestHandler;
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  const registry = eco.loadSkillRegistry();
  const catalogueProjects = registry.projects || [];

  // --- catalogue retrieval ---------------------------------------------------
  check('all 10 registered projects can be retrieved', () => {
    const projects = pi.listProjects();
    assert.equal(projects.length, 10);
    assert.equal(projects.length, catalogueProjects.length);
    for (const p of catalogueProjects) {
      const one = pi.getProject(p.id);
      assert.equal(one.id, p.id);
      assert.equal(one.name, p.name);
    }
  });

  check('unknown project id is rejected with UNKNOWN_PROJECT', () => {
    assert.throws(() => pi.getProject('does-not-exist'), (e) => e.code === 'UNKNOWN_PROJECT' && e.status === 404);
  });

  // --- search ----------------------------------------------------------------
  check('a project can be searched by its name', () => {
    const results = pi.searchProjects({ name: 'RADARMatrix' });
    assert.ok(results.some((p) => p.id === 'radarmatrix'));
  });

  check('a project can be searched by its domain', () => {
    const results = pi.searchProjects({ domain: 'AUDIO_INTELLIGENCE' });
    assert.ok(results.some((p) => p.id === 'radar-sonic-engine'));
  });

  check('a project can be searched by classification and repository', () => {
    const byClass = pi.searchProjects({ classification: 'INTERNAL_OPERATING_PLATFORM' });
    assert.ok(byClass.some((p) => p.id === 'radarmatrix'));
    const byRepo = pi.searchProjects({ repository: 'stayAKTiV/RADARMatrix' });
    assert.ok(byRepo.length >= 1);
    assert.ok(byRepo.every((p) => p.repositories.some((r) => r.repository === 'stayAKTiV/RADARMatrix')));
  });

  check('free-text search matches name, domain and repository', () => {
    assert.ok(pi.searchProjects({ q: 'podcast' }).some((p) => p.id === 'dumb'));
    assert.ok(pi.searchProjects({ q: 'RADARMe' }).some((p) => p.id === 'radarme'));
  });

  // --- repository verification states ---------------------------------------
  check('repository references retain their verification states', () => {
    const matrix = pi.getProject('radarmatrix');
    const repo = matrix.repositories.find((r) => r.repository === 'stayAKTiV/RADARMatrix');
    assert.equal(repo.verificationState, 'VERIFIED');
    assert.equal(repo.confirmed, true);
    const radarsite = pi.getProject('radarsite');
    const siteRepo = radarsite.repositories.find((r) => r.repository === 'remRADAR/RADARSite');
    assert.equal(siteRepo.verificationState, 'USER_REPORTED_UNVERIFIED');
    assert.equal(siteRepo.confirmed, false);
  });

  check('unverified repositories are never presented as confirmed', () => {
    for (const p of pi.listProjects()) {
      for (const r of p.repositories) {
        if (r.verificationState !== 'VERIFIED') assert.equal(r.confirmed, false, `${p.id}: ${r.repository} promoted`);
      }
    }
  });

  // --- evidence gating -------------------------------------------------------
  check('a gated delivery state without evidence is downgraded to UNKNOWN', () => {
    const result = pi.evidenceGatedState({ deliveryState: 'DEPLOYED', evidence: [] });
    assert.equal(result.state, 'UNKNOWN');
    assert.equal(result.gated, true);
    assert.match(result.reason, /without valid supporting evidence/);
  });

  check('a matching evidence label without a successful CI result is rejected', () => {
    const result = pi.evidenceGatedState({ deliveryState: 'TESTED', evidence: [{ kind: 'test', ref: 'ci/123' }] });
    assert.equal(result.state, 'UNKNOWN');
    assert.equal(result.gated, true);
    assert.match(result.reason, /without valid supporting evidence/);
    assert.equal(result.evidenceValidation[0].valid, false);
  });

  check('complete-looking CI evidence without trusted source attestation cannot promote TESTED', () => {
    const result = pi.evidenceGatedState({
      deliveryState: 'TESTED',
      evidence: [{
        kind: 'ci_run', runId: '123', conclusion: 'success',
        commitSha: 'a'.repeat(40), completedAt: '2026-12-20T10:00:00.000Z',
      }],
    });
    assert.equal(result.state, 'UNKNOWN');
    assert.match(result.evidenceValidation[0].reason, /trusted source attestation/);
  });

  check('a successful CI result tied to an exact commit can support TESTED', () => {
    const result = pi.evidenceGatedState({
      deliveryState: 'TESTED',
      evidence: [{
        kind: 'ci_run', ref: 'https://github.com/example/repo/actions/runs/123',
        runId: '123', conclusion: 'success',
        commitSha: 'a'.repeat(40), completedAt: '2026-12-20T10:00:00.000Z',
        sourceVerified: true, verifiedBy: 'github-readonly-verifier', verifiedAt: '2026-12-20T10:01:00.000Z',
      }],
    });
    assert.equal(result.state, 'TESTED');
    assert.equal(result.gated, true);
    assert.equal(result.evidenceValidation[0].valid, true);
  });

  check('VERIFIED requires independent verification, not a commit or CI label', () => {
    const weak = pi.evidenceGatedState({
      deliveryState: 'VERIFIED',
      evidence: [{ kind: 'ci_run', runId: '123', conclusion: 'success', commitSha: 'a'.repeat(40), completedAt: '2026-12-20T10:00:00Z' }],
    });
    assert.equal(weak.state, 'UNKNOWN');
    const strong = pi.evidenceGatedState({
      deliveryState: 'VERIFIED',
      evidence: [{ kind: 'verification', independent: true, checksPassed: true, verifier: 'independent-reviewer', verifiedAt: '2026-12-20T10:00:00Z', sourceVerified: true, verifiedBy: 'verification-adapter' }],
    });
    assert.equal(strong.state, 'VERIFIED');
  });

  check('non-gated states are reported as declared', () => {
    const result = pi.evidenceGatedState({ deliveryState: 'PLANNED', evidence: [] });
    assert.equal(result.state, 'PLANNED');
    assert.equal(result.gated, false);
  });

  check('no catalogue project is promoted to a gated state without evidence', () => {
    for (const p of pi.listProjects()) {
      if (pi.EVIDENCE_GATED_STATES.includes(p.deliveryState)) {
        assert.ok(p.evidence.length > 0, `${p.id}: gated state without evidence`);
      }
    }
  });

  // --- relationships ---------------------------------------------------------
  check('project-to-agent relationships resolve against the agent registry', () => {
    const sonic = pi.getProject('radar-sonic-engine');
    const agent = sonic.relatedAgents.find((a) => a.id === 'radar_sonic_engine');
    assert.ok(agent);
    assert.equal(agent.resolved, true);
    assert.equal(agent.status, 'PROPOSED');
    assert.ok(sonic.relatedSkills.some((s) => s.id === 'radar-sonic-engine' && s.resolved));
  });

  check('missing agent coverage is reported, not hidden', () => {
    const assignments = pi.projectAgentAssignments();
    const radarsite = assignments.find((a) => a.projectId === 'radarsite');
    assert.equal(radarsite.assignments.length, 0);
    assert.equal(radarsite.coverage, 'NO_AGENT_ASSIGNED');
    assert.equal(radarsite.escalation.required, true);
  });

  check('a PROPOSED agent is not treated as available for routing', () => {
    const assignments = pi.projectAgentAssignments();
    const sonic = assignments.find((a) => a.projectId === 'radar-sonic-engine');
    assert.equal(sonic.qualifiedAgents.length, 0);
    assert.equal(sonic.coverage, 'ASSIGNED_NOT_AVAILABLE');
    assert.equal(sonic.escalation.required, true);
  });

  check('task routing escalates when no qualified agent exists', () => {
    const routed = pi.routeProjectTask('radarmatrix', { goal: 'Review the project registry schema' });
    assert.equal(routed.execution.mode, 'plan_only');
    assert.equal(routed.execution.sideEffectsPerformed, false);
    assert.equal(routed.escalation.required, true);
    assert.equal(routed.independentVerification.required, true);
  });

  // --- integrity issues ------------------------------------------------------
  check('shared primary, extension and skill-home repository bindings are not false-positive duplicates', () => {
    const issues = pi.detectIssues();
    assert.equal(
      issues.issues.some((i) => i.kind === 'DUPLICATE_REPOSITORY_BINDING' && i.repository === 'stayAKTiV/RADARMatrix'),
      false,
    );
  });

  check('two primary project bindings to one repository are detected', () => {
    const fakeRegistry = {
      ...registry,
      projects: [
        { ...catalogueProjects[0], id: 'primary_one', relatedRepositories: [{ repository: 'org/shared', role: 'primary_source' }] },
        { ...catalogueProjects[1], id: 'primary_two', relatedRepositories: [{ repository: 'org/shared', role: 'primary_source' }] },
      ],
    };
    const issues = pi.detectIssues({ registry: fakeRegistry });
    const dup = issues.issues.find((i) => i.kind === 'DUPLICATE_REPOSITORY_BINDING' && i.repository === 'org/shared');
    assert.ok(dup);
    assert.deepEqual(dup.projects, ['primary_one', 'primary_two']);
  });

  check('integration readiness distinguishes missing adapters from missing authorization', () => {
    const integrationCatalogue = require('../apps/mcp-server/src/runtime/integration-catalogue.cjs');
    const records = integrationCatalogue.loadCatalogue();
    const resolved = pi.resolveRelations({ permittedIntegrations: ['github_readonly', 'audio_processing'] }, {
      agentRegistry: { agents: [] },
      routingRegistry: { skills: [] },
      catalogueData: records,
      workforceMap: { agentProfiles: {} },
    });
    const github = resolved.integrations.find((i) => i.id === 'github_readonly');
    assert.equal(github.status, 'AUTHORIZATION_REQUIRED');
    assert.equal(github.connectionState, 'UNKNOWN');
    const audio = resolved.integrations.find((i) => i.id === 'audio_processing');
    assert.equal(audio.status, 'ADAPTER_NOT_IMPLEMENTED');
  });

  check('unverified repositories are reported as issues', () => {
    const issues = pi.detectIssues();
    assert.ok(issues.issues.some((i) => i.kind === 'UNVERIFIED_REPOSITORY'));
  });

  check('invalid project references are detected', () => {
    const fakeRegistry = {
      ...registry,
      projects: [{ ...catalogueProjects[0], id: 'broken', relatedAgents: ['ghost_agent'], skillId: 'ghost_skill' }],
    };
    const issues = pi.detectIssues({ registry: fakeRegistry });
    assert.ok(issues.issues.some((i) => i.kind === 'UNKNOWN_AGENT_REFERENCE' && i.reference === 'ghost_agent'));
    assert.ok(issues.issues.some((i) => i.kind === 'UNKNOWN_SKILL_REFERENCE' && i.reference === 'ghost_skill'));
  });

  check('stale project records are detected', () => {
    const fakeRegistry = {
      ...registry,
      projects: [{ ...catalogueProjects[0], id: 'old', provenance: { registeredAt: '2020-01-01T00:00:00.000Z' } }],
    };
    const issues = pi.detectIssues({ registry: fakeRegistry });
    assert.ok(issues.issues.some((i) => i.kind === 'STALE_PROJECT_RECORD' && i.projectId === 'old'));
  });

  // --- health report ---------------------------------------------------------
  check('project health report is honest without a GitHub adapter', () => {
    const report = pi.projectHealthReport();
    assert.equal(report.github.available, false);
    assert.equal(report.github.reason, 'NO_GITHUB_ADAPTER_SUPPLIED');
    assert.equal(report.projects.length, 10);
  });

  // --- Control Centre API ----------------------------------------------------
  const runtime = await createRuntime();
  const handler = createRequestHandler(runtime);

  await checkAsync('project data is available through the authenticated Control Centre API', async () => {
    const res = makeResponse();
    await handler(makeRequest('GET', '/api/projects'), res);
    const body = JSON.parse(res.body);
    assert.equal(res.statusCode, 200);
    assert.equal(body.success, true);
    assert.equal(body.data.projects.length, 10);
    assert.equal(body.data.workspaceId, 'w_dev');
  });

  await checkAsync('GitHub project health endpoint reports unavailable until a delegated adapter is supplied', async () => {
    const res = makeResponse();
    await handler(makeRequest('GET', '/api/projects/github-health'), res);
    const body = JSON.parse(res.body);
    assert.equal(res.statusCode, 200);
    assert.equal(body.success, true);
    assert.equal(body.data.available, false);
    assert.equal(body.data.status, 'ADAPTER_UNAVAILABLE');
  });

  await checkAsync('project detail and search endpoints serve registry data', async () => {
    const detail = makeResponse();
    await handler(makeRequest('GET', '/api/projects/radarmatrix'), detail);
    assert.equal(detail.statusCode, 200);
    assert.equal(JSON.parse(detail.body).data.project.id, 'radarmatrix');

    const search = makeResponse();
    await handler(makeRequest('GET', '/api/projects/search?domain=AUDIO_INTELLIGENCE'), search);
    assert.equal(search.statusCode, 200);
    assert.ok(JSON.parse(search.body).data.projects.some((p) => p.id === 'radar-sonic-engine'));
  });

  await checkAsync('unauthorized project mutations are rejected', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = makeResponse();
      await handler(makeRequest(method, '/api/projects/radarmatrix', { deliveryState: 'VERIFIED' }), res);
      assert.equal(res.statusCode, 405, `${method} should be rejected`);
      assert.equal(JSON.parse(res.body).error.code, 'PROJECT_MUTATION_FORBIDDEN');
    }
  });

  await checkAsync('trusted authentication identity overrides caller-supplied identity headers', async () => {
    const trustedHandler = createRequestHandler(runtime, {
      authenticateRequest: async () => ({ caller_id: 'trusted_user', workspace_id: 'w_dev', permissions: ['projects:read'] }),
    });
    const res = makeResponse();
    await trustedHandler(makeRequest('GET', '/api/projects', null, {
      'x-radarmatrix-caller-id': 'attacker',
      'x-radarmatrix-workspace-id': 'w_other',
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).data.workspaceId, 'w_dev');
  });

  await checkAsync('production project API fails closed without an authentication adapter', async () => {
    const productionBoundaryHandler = createRequestHandler(runtime, { requireTrustedProjectAuth: true });
    const res = makeResponse();
    await productionBoundaryHandler(makeRequest('GET', '/api/projects'), res);
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body).error.code, 'PROJECT_AUTHENTICATOR_UNAVAILABLE');
  });

  await checkAsync('project API rejects missing authenticated identity', async () => {
    const unauthenticatedHandler = createRequestHandler(runtime, { authenticateRequest: async () => null });
    const res = makeResponse();
    await unauthenticatedHandler(makeRequest('GET', '/api/projects'), res);
    assert.equal(res.statusCode, 401);
    assert.equal(JSON.parse(res.body).error.code, 'AUTHENTICATION_REQUIRED');
  });

  await checkAsync('project API enforces explicit read permission', async () => {
    const forbiddenHandler = createRequestHandler(runtime, {
      authenticateRequest: async () => ({ caller_id: 'trusted_user', workspace_id: 'w_dev', permissions: [] }),
    });
    const res = makeResponse();
    await forbiddenHandler(makeRequest('GET', '/api/projects'), res);
    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).error.code, 'PROJECT_READ_FORBIDDEN');
  });

  await checkAsync('cross-workspace project data cannot leak', async () => {
    const otherWorkspaceHandler = createRequestHandler(runtime, {
      authenticateRequest: async () => ({ caller_id: 'trusted_user', workspace_id: 'w_other', permissions: ['projects:read'] }),
    });
    const res = makeResponse();
    await otherWorkspaceHandler(makeRequest('GET', '/api/projects'), res);
    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).error.code, 'WORKSPACE_MISMATCH');
  });

  await checkAsync('unknown project returns 404 through the API', async () => {
    const res = makeResponse();
    await handler(makeRequest('GET', '/api/projects/nope'), res);
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).error.code, 'UNKNOWN_PROJECT');
  });

  rmSync(dir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  console.log(`\nProject intelligence tests: ${result.passed} passed, ${result.failed} failed`);
  process.exit(result.failed > 0 ? 1 : 0);
}
