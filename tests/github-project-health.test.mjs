import assert from 'node:assert/strict';
import { inspectProjectsWithGitHub } from '../apps/mcp-server/src/runtime/github-project-health.mjs';

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  const projects = [{
    id: 'radarmatrix',
    name: 'RADARMatrix',
    repositories: [{
      repository: 'stayAKTiV/RADARMatrix',
      verifiedRef: 'feat/instagram-remradar-readonly-pilot',
      verifiedCommit: 'a'.repeat(40),
    }],
  }];

  await check('missing adapter is reported unavailable without simulated repository data', async () => {
    const result = await inspectProjectsWithGitHub({ projects });
    assert.equal(result.available, false);
    assert.equal(result.status, 'ADAPTER_UNAVAILABLE');
    assert.equal(result.repositories.length, 0);
  });

  await check('missing delegated authority prevents any GitHub adapter call', async () => {
    let calls = 0;
    const adapter = { status: 'connected', execute: async () => { calls += 1; return { status: 'executed', stdout: '[]' }; } };
    const result = await inspectProjectsWithGitHub({ projects, adapter, authorityFor: async () => null });
    assert.equal(result.available, false);
    assert.equal(result.repositories[0].status, 'DELEGATED_AUTHORITY_UNAVAILABLE');
    assert.equal(calls, 0);
  });

  await check('read-only branch and pinned-commit inspection uses delegated authority', async () => {
    const calls = [];
    const authority = { agent_id: 'github_auditor', workspace_id: 'w_test', grant: { grant_id: 'grant_test' } };
    const adapter = {
      status: 'connected',
      async execute(request) {
        calls.push(request);
        if (request.command === 'github.read.branches') {
          return { status: 'executed', exitCode: 200, stdout: JSON.stringify([
            { name: 'main', commit: { sha: 'b'.repeat(40) } },
            { name: 'feat/instagram-remradar-readonly-pilot', commit: { sha: 'c'.repeat(40) } },
          ]) };
        }
        if (request.command === 'github.read.commit') {
          return { status: 'executed', exitCode: 200, stdout: JSON.stringify({ sha: 'a'.repeat(40) }) };
        }
        return { status: 'denied', notes: 'unknown_operation' };
      },
    };
    const result = await inspectProjectsWithGitHub({
      projects,
      adapter,
      authorityFor: async () => authority,
      now: () => '2026-12-20T12:00:00.000Z',
    });
    assert.equal(result.status, 'AVAILABLE');
    assert.equal(result.repositories[0].branchCount, 2);
    assert.equal(result.repositories[0].verifiedRefExists, true);
    assert.equal(result.repositories[0].verifiedRefHeadSha, 'c'.repeat(40));
    assert.equal(result.repositories[0].pinnedCommit.shaMatches, true);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.authority === authority));
    assert.ok(calls.every((call) => call.command.startsWith('github.read.')));
  });

  await check('denied GitHub access is not reported as healthy', async () => {
    const adapter = { status: 'connected', execute: async () => ({ status: 'denied', notes: 'http_403' }) };
    const result = await inspectProjectsWithGitHub({
      projects, adapter,
      authorityFor: async () => ({ agent_id: 'a', workspace_id: 'w', grant: {} }),
    });
    assert.equal(result.available, false);
    assert.equal(result.repositories[0].status, 'DENIED');
  });

  await check('malformed repository references are rejected before adapter calls', async () => {
    let calls = 0;
    const adapter = { status: 'connected', execute: async () => { calls += 1; return { status: 'executed', stdout: '[]' }; } };
    const result = await inspectProjectsWithGitHub({
      projects: [{ id: 'bad', repositories: [{ repository: 'https://github.com/org/repo' }] }],
      adapter, authorityFor: async () => ({ agent_id: 'a', workspace_id: 'w', grant: {} }),
    });
    assert.equal(result.repositories[0].status, 'INVALID_REPOSITORY_REFERENCE');
    assert.equal(calls, 0);
  });

  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  console.log(`\nGitHub project health tests: ${result.passed} passed, ${result.failed} failed`);
  process.exit(result.failed > 0 ? 1 : 0);
}
