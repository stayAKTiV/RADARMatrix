/**
 * Control Centre Data Layer & Endpoint Tests (RADARMatrix 2, Phase 2)
 *
 * Validates the read-only control centre:
 *  - organisation overview reflects actual registry/catalogue/queue state
 *  - task observatory reports real tasks and honestly reports unavailable
 *    when no queue is configured
 *  - extension registry uses the controlled lifecycle and never executes
 *  - MCP tool discovery reflects declarations only
 *  - permission review shows execute actions require authorization
 *  - connector management never claims connected without a live check
 *  - the /api/admin/* endpoints return the same real data
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const controlCentre = require('../apps/mcp-server/src/runtime/control-centre.cjs');
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');

process.env.RADARMATRIX_RUNTIME_MODE = 'development';
process.env.RADARMATRIX_NO_LISTEN = '1';
const { createRequestHandler } = await import('../apps/brand-studio/server.mjs');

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
async function call(handler, method, url) {
  const response = makeResponse();
  await handler(makeRequest(method, url), response);
  return { status: response.statusCode, body: JSON.parse(response.body) };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; } catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  const registry = eco.loadAgentRegistry();

  // --- organisation overview -------------------------------------------------
  const overview = controlCentre.organisationOverview();
  check('overview reports actual agent counts from the registry', () => {
    assert.equal(overview.agents.total, registry.agents.length);
    const proposed = registry.agents.filter((a) => a.status === 'PROPOSED').length;
    assert.equal(overview.agents.planned, proposed);
    assert.equal(overview.agents.active, 0, 'no agent is ACTIVE');
  });
  check('overview reports all 18 departments catalogued', () => {
    assert.equal(overview.departments.total, 18);
    assert.equal(overview.departments.catalogued, 18);
  });
  check('overview reports the registered projects from the canonical catalogue', () => {
    const skillRegistry = eco.loadSkillRegistry();
    const projects = skillRegistry.projects || [];
    assert.equal(overview.projects.total, projects.length);
    assert.equal(overview.projects.registered, projects.filter((p) => p.status === 'REGISTERED').length);
    assert.ok(projects.length >= 10, 'the REM project catalogue must be present');
  });
  check('overview reports skills and integrations from canonical sources', () => {
    assert.equal(overview.skills.total, 18);
    assert.ok(overview.integrations.total > 0);
    assert.equal(overview.integrations.operational, 0, 'no integration is operational without a live check');
  });
  check('overview honestly reports tasks unavailable without a queue', () => {
    assert.equal(overview.tasks.configured, false);
    assert.equal(overview.tasks.reason, 'NO_TASK_QUEUE_CONFIGURED');
  });

  // --- task observatory --------------------------------------------------------
  const dir = mkdtempSync(join(tmpdir(), 'control-centre-'));
  const queue = createTaskQueue({ filePath: join(dir, 'tasks.json'), random: () => 1 });
  queue.enqueue({ kind: 'agent.plan', agentId: 'succubus_research_intelligence', input: { question: 'Test question' }, priority: 'P1' });
  queue.enqueue({ kind: 'agent.plan', agentId: 'succubus_research_intelligence', input: { question: 'High impact' }, requiresApproval: true });
  const observatory = controlCentre.taskObservatory({ taskQueue: queue });
  check('observatory reports real queued tasks', () => {
    assert.equal(observatory.available, true);
    assert.equal(observatory.summary.total, 2);
    assert.equal(observatory.byStatus.QUEUED, 2);
  });
  check('observatory lists tasks with operational fields', () => {
    const task = observatory.tasks[0];
    assert.ok(task.id && task.kind && task.status && task.priority);
    assert.ok('attempts' in task && 'createdAt' in task);
  });
  check('observatory honestly reports unavailable without a queue', () => {
    const empty = controlCentre.taskObservatory();
    assert.equal(empty.available, false);
    assert.equal(empty.reason, 'NO_TASK_QUEUE_CONFIGURED');
    assert.deepEqual(empty.tasks, []);
  });
  check('overview reflects a configured queue', () => {
    const withQueue = controlCentre.organisationOverview({ taskQueue: queue });
    assert.equal(withQueue.tasks.configured, true);
    assert.equal(withQueue.tasks.total, 2);
  });
  rmSync(dir, { recursive: true, force: true });

  // --- extension registry ------------------------------------------------------
  const extensions = controlCentre.extensionRegistry();
  check('extension registry uses the controlled lifecycle', () => {
    assert.deepEqual(extensions.lifecycle, ['DISCOVERED', 'REVIEWED', 'INSTALLED', 'CONFIGURED', 'ENABLED', 'DISABLED', 'REMOVED']);
  });
  check('extensions are honestly stated and never executable from this view', () => {
    assert.ok(extensions.total >= 3);
    assert.ok(extensions.extensions.every((e) => e.executable === false));
    const browser = extensions.extensions.find((e) => e.id === 'radarmatrix-browser');
    assert.equal(browser.lifecycle, 'DISCOVERED', 'browser extension is not built or installed');
  });

  // --- MCP tool discovery --------------------------------------------------------
  const mcp = controlCentre.mcpToolDiscovery();
  check('MCP discovery reflects agent tool declarations', () => {
    assert.ok(mcp.total > 0);
    const listAgents = mcp.tools.find((t) => t.tool === 'radar.list_agents');
    assert.ok(listAgents, 'radar.list_agents must be discoverable');
    assert.ok(listAgents.declaredBy.length > 0);
  });
  check('MCP gateway record is honestly not authorized or connected', () => {
    assert.ok(mcp.gatewayRecord);
    assert.equal(mcp.gatewayRecord.authorizationState, 'UNAUTHORIZED_UNVERIFIED');
    assert.equal(mcp.gatewayRecord.adapterImplemented, true);
  });

  // --- permission review -----------------------------------------------------------
  const permissions = controlCentre.permissionReview();
  check('permission review covers every agent', () => {
    assert.equal(permissions.length, registry.agents.length);
  });
  check('execute actions always require authorization', () => {
    assert.ok(permissions.every((p) => p.executeRequiresAuthorization === true));
    assert.ok(permissions.every((p) => Array.isArray(p.permissions.execute)));
  });

  // --- connector management ----------------------------------------------------------
  const connectors = controlCentre.connectorManagement();
  check('connectors are never operational without a live check', () => {
    assert.ok(connectors.length > 0);
    assert.ok(connectors.every((c) => c.operational === false));
    assert.ok(connectors.every((c) => ['UNKNOWN', 'UNAVAILABLE', 'NOT_CHECKED'].includes(c.connectionState)));
  });

  // --- HTTP endpoints ------------------------------------------------------------------
  const handler = createRequestHandler({ gateway: {}, storageMode: 'json', runtimeError: null });
  const endpoints = [
    ['/api/admin/overview', (body) => body.data.organisation.system === 'RADARMatrix 2'],
    ['/api/admin/tasks', (body) => body.data.available === false],
    ['/api/admin/extensions', (body) => body.data.extensions.length >= 3 && Array.isArray(body.data.lifecycle)],
    ['/api/admin/permissions', (body) => body.data.length === registry.agents.length],
    ['/api/admin/mcp-tools', (body) => body.data.total > 0],
    ['/api/admin/connectors', (body) => body.data.every((c) => c.operational === false)],
  ];
  for (const [path, predicate] of endpoints) {
    await (async () => {
      try {
        const result = await call(handler, 'GET', path);
        assert.equal(result.status, 200, `${path} must return 200`);
        assert.equal(result.body.success, true);
        assert.ok(predicate(result.body), `${path} returned unexpected data`);
        passed += 1;
      } catch (error) {
        failed += 1;
        console.error(`  FAIL endpoint ${path}: ${error.message}`);
      }
    })();
  }

  // read-only: write methods are not accepted on control centre endpoints
  {
    const result = await call(handler, 'POST', '/api/admin/overview');
    check('control centre endpoints are read-only (POST rejected)', () => {
      assert.equal(result.status, 404);
    });
  }

  console.log(`Control centre tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
