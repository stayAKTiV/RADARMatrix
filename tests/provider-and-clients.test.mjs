import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createProviderCapabilityRegistry } = require('../apps/mcp-server/src/runtime/provider-capability-registry.cjs');
const { createExecutionManifest } = require('../apps/mcp-server/src/runtime/execution-manifest.cjs');
const { createApiClientRegistry } = require('../apps/mcp-server/src/runtime/api-client-registry.cjs');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('provider registry distinguishes catalogue, configuration and live invocation states', async () => {
  const registry = createProviderCapabilityRegistry({
    env: {},
    invoke: async () => ({ invoked: true, content: 'ok', providerId: 'mock', model: 'mock-model' }),
  });
  const providers = registry.list();
  assert.ok(providers.length > 0);
  assert.equal(providers[0].states.discovered, 'DISCOVERED');
  const providerId = providers[0].id;
  const result = await registry.check(providerId);
  assert.equal(result.available, true);
  assert.equal(result.states.reachable, 'REACHABLE');
  assert.equal(result.states.invocationSuccessful, 'SUCCESS');
  assert.equal(registry.summary().availableInvocations, 1);
});

test('provider health records rate limits and failures without credentials', async () => {
  const registry = createProviderCapabilityRegistry({
    env: {},
    invoke: async () => ({ invoked: false, reason: 'RATE_LIMITED', status: 429 }),
  });
  const providerId = registry.list()[0].id;
  const result = await registry.check(providerId);
  assert.equal(result.available, false);
  assert.equal(result.states.rateLimited, 'RATE_LIMITED');
  assert.equal(result.states.invocationSuccessful, 'FAILED');
  assert.equal(JSON.stringify(result).includes('credential'), false);
});

test('execution manifest never silently promotes plan-only agents', () => {
  const manifest = createExecutionManifest();
  const agents = manifest.list();
  assert.ok(agents.length > 0);
  assert.ok(agents.every((agent) => agent.operational === false));
  assert.throws(() => manifest.assertExecutionAllowed('radar_master_intelligence', 'radar.dispatch_task'), (error) => error.code === 'EXECUTION_DENIED');
  assert.throws(() => manifest.get('not_an_agent'), (error) => error.code === 'AGENT_NOT_IN_MANIFEST');
});

test('API client keys are hashed, workspace scoped, rotatable and revocable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'api-clients-'));
  try {
    const filePath = join(dir, 'registry.json');
    const registry = createApiClientRegistry({ filePath });
    const registered = registry.register({ clientName: 'Test client', workspaceId: 'w_one', scopes: ['radar.read'], allowedTools: ['radar.search'] });
    assert.ok(registered.rawKey.startsWith('rmx_'));
    assert.ok(registered.clientId);
    const stored = readFileSync(filePath, 'utf8');
    assert.equal(stored.includes(registered.rawKey), false);
    assert.equal(registry.authenticate(registered.rawKey, { workspaceId: 'w_one' }).clientId, registered.clientId);
    assert.throws(() => registry.authenticate(registered.rawKey, { workspaceId: 'w_two' }), (error) => error.code === 'WORKSPACE_FORBIDDEN');
    const rotated = registry.rotate(registered.clientId);
    assert.notEqual(rotated.rawKey, registered.rawKey);
    assert.throws(() => registry.authenticate(registered.rawKey), (error) => error.code === 'UNAUTHENTICATED');
    assert.equal(registry.authenticate(rotated.rawKey).clientId, registered.clientId);
    registry.revoke(registered.clientId);
    assert.throws(() => registry.authenticate(rotated.rawKey), (error) => error.code === 'UNAUTHENTICATED');
    const listed = registry.list()[0];
    assert.equal('rawKey' in listed, false);
    assert.equal('keyHash' in listed, false);
    assert.ok(registry.auditLog().some((entry) => entry.action === 'client_rotated'));
    assert.ok(registry.auditLog().some((entry) => entry.action === 'client_revoked'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}: ${error.stack || error.message}`);
    }
  }
  console.log(`Provider and client tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  if (result.failed) process.exit(1);
}
