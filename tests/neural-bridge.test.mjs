/**
 * RADAR Neural Bridge — automated integration test suite.
 *
 * Covers the required checks A–J for the Matrix control plane and the
 * Freebuff adapter:
 *   A. Matrix can submit a task (real HTTP route, bearer auth).
 *   B. The adapter dispatches to Freebuff (documented @codebuff/sdk interface).
 *   C. Freebuff returns execution events (SDK events mapped to canonical events).
 *   D. Matrix receives the event (persisted on the canonical task).
 *   E. Artifacts can be retrieved (written and read back through the API).
 *   F. Task status remains consistent (monotonic events, terminal status).
 *   G. Unauthorized requests are rejected (401 / fail closed).
 *   H. Failed tasks are reported honestly (no fabricated success).
 *   I. Duplicate submissions do not cause duplicate execution.
 *   J. A task can resume after a worker restart (lease recovery), and the
 *      capability report explicitly states durable mid-run resume is not
 *      supported.
 *
 * Provider events in this suite come from a contract test double injected via
 * the adapter's documented `sdkLoader` seam, or from the real adapter's
 * honest NOT_CONFIGURED path. This suite does NOT claim a live Freebuff run.
 * The live run lives in tests/freebuff-live.integration.test.mjs and requires
 * CODEBUFF_API_KEY.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFreebuffAdapter, buildPrompt, mapSdkEvent, FreebuffAdapterError } from '../apps/matrix-api/providers/freebuff/index.mjs';
import { createCanonicalTask, validateCanonicalTask, TASK_CONTRACT_VERSION } from '../apps/matrix-api/providers/task-contract.mjs';
import { createNeuralBridge } from '../apps/matrix-api/neural-bridge.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const agentRegistryPath = join(repoRoot, 'apps', 'agent-skills', 'agent-registry.json');

let passed = 0;
let failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed += 1; results.push(`  ✓ ${name}`); console.log(`  ✓ ${name}`); }
  else { failed += 1; results.push(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const tempDirs = [];
function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'radar-nb-ws-'));
  tempDirs.push(dir);
  execFileSync('git', ['init', '-q', '-b', 'test/neural-bridge'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'RADAR Test'], { cwd: dir });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# Test workspace\n\nDocumentation can be improved.\n');
  writeFileSync(join(dir, 'docs', 'GUIDE.md'), '# Guide\n\nPlaceholder text.\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

function makeDataDir(prefix = 'radar-nb-data-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Contract test double for the @codebuff/sdk surface used by the adapter. */
function makeFakeSdk({ events = [], output = { type: 'lastMessage', value: ['Done.'] }, writeFiles = null, fail = null } = {}) {
  const calls = [];
  class CodebuffClient {
    constructor(options) { this.options = options; }
    async run(options) {
      calls.push({ clientOptions: this.options, runOptions: options });
      if (options.handleEvent) {
        for (const event of events) await options.handleEvent(event);
      }
      if (writeFiles) writeFiles(this.options.cwd);
      if (fail) throw new Error(fail);
      return { output, sessionState: { fake: true } };
    }
  }
  return { sdk: { CodebuffClient }, calls };
}

function makeExecutingAdapter({ onDispatch = null, events = null, workspaceDir = null, artifacts = null, configured = true } = {}) {
  const dispatches = [];
  const adapter = {
    provider: 'freebuff',
    adapterVersion: 'test-double',
    configured,
    agent: 'codebuff/base@0.0.16',
    status: () => ({ provider: 'freebuff', configured, adapterVersion: 'test-double', sdkInstalled: true, agent: adapter.agent, reason: configured ? null : 'CODEBUFF_API_KEY is not set' }),
    async dispatch(task, { onEvent }) {
      dispatches.push(task.task_id);
      if (onDispatch) await onDispatch(task, onEvent);
      const emit = events || [
        ['execution.started', { agentId: 'codebuff/base@0.0.16' }],
        ['progress.message', { text: 'Inspecting repository' }],
        ['progress.tool_call', { toolName: 'read_files', toolCallId: 'call_1' }],
        ['progress.tool_result', { toolName: 'read_files', toolCallId: 'call_1' }],
        ['progress.step_finished', { totalCost: 0 }],
      ];
      for (const [type, data] of emit) onEvent(type, data);
      return {
        ok: true,
        outputText: 'Proposed documentation improvement: clarify the README.',
        runState: null,
        filesChanged: [],
        receipt: {
          receipt_id: 'rcpt_test_' + task.task_id,
          adapter: 'freebuff', adapterVersion: 'test-double', task_id: task.task_id,
          agent_requested: task.agent_id, agent_executed: 'codebuff/base@0.0.16',
          ok: true, provider_event_count: emit.length, provider_errors: [], output_type: 'lastMessage',
          latency_ms: 12, files_changed: [], error_code: null, error_message: null,
        },
      };
    },
    async collectArtifacts(task, { outputText }) {
      if (artifacts) return artifacts;
      const summary = `# Summary\n\n${outputText}\n`;
      return [
        { name: 'summary.md', kind: 'summary', content: summary, bytes: Buffer.byteLength(summary), sha256: null },
        { name: 'changes.diff', kind: 'diff', content: '', bytes: 0, sha256: null },
      ];
    },
    cancel: () => ({ cancelled: true, reason: 'abort_signal_sent' }),
  };
  return { adapter, dispatches };
}

try {
  console.log('\nB. Adapter dispatch contract (documented @codebuff/sdk surface)');
  {
    const ws = makeWorkspace();
    const fake = makeFakeSdk({
      events: [
        { type: 'start', agentId: 'codebuff/base@0.0.16', messageHistoryLength: 0 },
        { type: 'text', text: 'Reading README.md' },
        { type: 'tool_call', toolCallId: 'c1', toolName: 'read_files', input: { filePaths: ['README.md'] } },
        { type: 'tool_result', toolCallId: 'c1', toolName: 'read_files', output: 'ok', input: {} },
        { type: 'finish', totalCost: 0 },
      ],
      output: { type: 'lastMessage', value: ['The README could clarify setup steps.'] },
      writeFiles: (cwd) => writeFileSync(join(cwd, 'docs', 'GUIDE.md'), '# Guide\n\nImproved wording.\n'),
    });
    const env = {
      CODEBUFF_API_KEY: 'cb-test-key-000000000000',
      RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ test_ws: ws }),
      OTHER_SERVICE_TOKEN: 'super-secret-value-123456',
    };
    const adapter = createFreebuffAdapter({ env, workspaceRoot: repoRoot, sdkLoader: async () => fake.sdk });
    const task = createCanonicalTask({
      workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
      task_description: 'Inspect the repository and propose a documentation improvement.',
      context_reference: { branch: 'test/neural-bridge', token: 'super-secret-value-123456' },
    }, {});
    const emitted = [];
    const result = await adapter.dispatch(task, { onEvent: (type, data) => emitted.push({ type, ...data }) });

    const call = fake.calls[0];
    check('B1: CodebuffClient.run is called with the configured agent and cwd', call?.runOptions?.agent === 'codebuff/base@0.0.16' && call?.clientOptions?.cwd === ws);
    check('B2: the SDK receives the API key server-side only', call?.clientOptions?.apiKey === 'cb-test-key-000000000000');
    check('B3: the prompt carries the task description and redacts environment secrets', call.runOptions.prompt.includes('Inspect the repository') && !call.runOptions.prompt.includes('super-secret-value-123456') && call.runOptions.prompt.includes('[REDACTED]'));
    check('B4: cancellation signal is passed to the SDK run', call.runOptions.signal instanceof AbortSignal);
    check('C1: SDK events map to canonical Matrix event types', emitted.map((e) => e.type).join(',') === 'execution.started,progress.message,progress.tool_call,progress.tool_result,progress.step_finished');
    check('C2: dispatched run returns ok with a structured receipt', result.ok === true && result.receipt.adapter === 'freebuff' && result.receipt.receipt_id.startsWith('rcpt_') && result.receipt.provider_event_count === 5);
    check('E0: adapter detects the changed file in the workspace', result.filesChanged.some((f) => f.path === 'docs/GUIDE.md'));
    const collected = await adapter.collectArtifacts(task, { outputText: result.outputText });
    check('E1: adapter collects summary and git artifacts', collected.some((a) => a.name === 'summary.md') && collected.some((a) => a.name === 'changes.diff') && collected.find((a) => a.name === 'changes.diff').content.includes('Improved wording'));
    check('B5: secret values are redacted from collected artifacts', !collected.find((a) => a.name === 'summary.md').content.includes('super-secret-value-123456'));

    const failedSdk = makeFakeSdk({ output: { type: 'error', message: 'provider rejected the request' } });
    const failedAdapter = createFreebuffAdapter({ env, sdkLoader: async () => failedSdk.sdk });
    const failedRun = await failedAdapter.dispatch(task, {});
    check('H0: an SDK error output is never reported as success', failedRun.ok === false && failedRun.receipt.error_code === 'FREEBUFF_AGENT_ERROR');
  }

  console.log('\nB/C/H. Real adapter without CODEBUFF_API_KEY refuses honestly');
  {
    const adapter = createFreebuffAdapter({ env: { RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ test_ws: makeWorkspace() }) }, workspaceRoot: repoRoot });
    const status = adapter.status();
    check('B6: adapter reports configured:false when CODEBUFF_API_KEY is absent', status.configured === false && /CODEBUFF_API_KEY/.test(status.reason || ''));
    let error = null;
    try {
      await adapter.dispatch(createCanonicalTask({ workspace_id: 'test_ws', agent_id: 'agent', task_description: 'x' }, {}), {});
    } catch (e) { error = e; }
    check('H1: dispatch without a key fails with FREEBUFF_NOT_CONFIGURED', error instanceof FreebuffAdapterError && error.code === 'FREEBUFF_NOT_CONFIGURED');
    check('B7: adapter reports the real SDK package version', status.sdkInstalled === true && typeof status.sdkVersion === 'string' && status.sdkVersion.length > 0, `sdkVersion=${status.sdkVersion}`);
    let wsError = null;
    try {
      await adapter.dispatch(createCanonicalTask({ workspace_id: 'unregistered_ws', agent_id: 'agent', task_description: 'x' }, {}), {});
    } catch (e) { wsError = e; }
    check('A5: an unregistered workspace is refused before any SDK call', wsError?.code === 'FREEBUFF_NOT_CONFIGURED' || wsError?.code === 'WORKSPACE_NOT_REGISTERED');
  }

  console.log('\nD/E/F/I/J. Matrix control plane with durable queue');
  {
    const ws = makeWorkspace();
    const dataDir = makeDataDir();
    const env = { RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ test_ws: ws }) };
    const { adapter, dispatches } = makeExecutingAdapter();
    const bridge = createNeuralBridge({ env, adapter, dataDir, agentRegistryPath });

    const first = bridge.submit({
      workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
      task_description: 'Inspect the repository and propose one documentation improvement.',
      context_reference: 'test/neural-bridge',
    });
    check('A1: Matrix submits a task and returns the canonical contract', first.task.contract_version === TASK_CONTRACT_VERSION && validateCanonicalTask(first.task) === true);
    check('A2: the canonical task has every required field', ['task_id', 'workspace_id', 'agent_id', 'execution_provider', 'task_description', 'context_reference', 'permission_scope', 'approval_state', 'execution_status', 'event_sequence', 'artifact_references', 'verification_result'].every((f) => f in first.task));
    check('A3: the task is accepted and dispatched to the durable queue as QUEUED', first.task.execution_status === 'QUEUED' && first.duplicate === false);

    const duplicate = bridge.submit({
      workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
      task_description: 'Inspect the repository and propose one documentation improvement.',
      context_reference: 'test/neural-bridge',
    });
    check('I1: a duplicate submission returns the same Matrix task id', duplicate.duplicate === true && duplicate.task.task_id === first.task.task_id);

    await bridge.idle();
    const after = bridge.get(first.task.task_id);
    check('D1: Matrix receives the provider events on the persisted task', after.event_sequence.some((e) => e.type === 'execution.started') && after.event_sequence.some((e) => e.type === 'progress.tool_call') && after.event_sequence.some((e) => e.type === 'execution.completed'));
    check('D2: event_sequence is monotonic and complete', after.event_sequence.every((e, i) => e.seq === i + 1));
    check('F1: task status is COMPLETED only after a provider receipt', after.execution_status === 'COMPLETED' && after.verification_result.passed === true && after.verification_result.receipt.receipt_id === `rcpt_test_${first.task.task_id}`);
    check('E2: artifacts are referenced on the task and readable back', after.artifact_references.length === 2 && bridge.readArtifact(first.task.task_id, 'summary.md').content.includes('Proposed documentation improvement'));
    check('I2: duplicate submissions caused exactly one provider dispatch', dispatches.filter((id) => id === first.task.task_id).length === 1);
    check('A4: an unknown agent id is rejected before queueing', (() => { try { bridge.submit({ workspace_id: 'test_ws', agent_id: 'not_a_real_agent', task_description: 'x' }); return false; } catch (e) { return e.code === 'UNKNOWN_AGENT'; } })());

    // Approval gate: write scope is held until the founder approves.
    const writeTask = bridge.submit({
      workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
      task_description: 'Propose a patch to docs/GUIDE.md',
      permission_scope: 'test_branch_write',
    });
    check('G0: write-scope tasks require founder approval before dispatch', writeTask.task.approval_state === 'pending' && writeTask.task.execution_status === 'QUEUED');
    await bridge.idle();
    check('G1: an unapproved write task is not dispatched', dispatches.filter((id) => id === writeTask.task.task_id).length === 0 && bridge.get(writeTask.task.task_id).execution_status === 'QUEUED');
    const approved = bridge.approve(writeTask.task.task_id);
    check('G2: founder approval releases the task', approved.approval_state === 'approved');
    await bridge.idle();
    check('G3: an approved task runs after approval', bridge.get(writeTask.task.task_id).execution_status === 'COMPLETED');
  }

  console.log('\nH. Failed execution is reported honestly');
  {
    const dataDir = makeDataDir();
    const { adapter } = makeExecutingAdapter({
      onDispatch: async () => { const e = new Error('Upstream provider rejected the request'); e.code = 'PERMANENT'; throw e; },
    });
    const bridge = createNeuralBridge({ env: {}, adapter, dataDir, agentRegistryPath });
    const submitted = bridge.submit({ workspace_id: 'test_ws', agent_id: 'radar_master_intelligence', task_description: 'Simple read-only check' });
    await bridge.idle();
    const task = bridge.get(submitted.task.task_id);
    check('H2: a provider failure ends in DEAD_LETTER, not COMPLETED', task.execution_status === 'DEAD_LETTER');
    check('H3: the failure carries the honest error and a failed verification', task.verification_result?.passed === false && /rejected/.test(task.failure?.message || ''));
    check('H4: no execution.completed event is recorded for a failed task', !task.event_sequence.some((e) => e.type === 'execution.completed') && task.event_sequence.some((e) => e.type === 'execution.failed'));
    check('H5: retry is refused with an explicit code for a dead-letter task', (() => { try { bridge.retry(submitted.task.task_id); return false; } catch (e) { return e.code === 'RETRY_NOT_AVAILABLE'; } })());
  }

  console.log('\nJ. Resume after worker restart (lease recovery)');
  {
    const dataDir = makeDataDir();
    const env = { RADARMATRIX_NEURAL_BRIDGE_LEASE_MS: '200' };
    const { adapter, dispatches } = makeExecutingAdapter();
    const bridge1 = createNeuralBridge({ env, adapter, dataDir, agentRegistryPath });
    const submitted = bridge1.submit({ workspace_id: 'test_ws', agent_id: 'radar_master_intelligence', task_description: 'Survive a worker restart' });
    // Simulate a worker that claimed the task and died before completing it.
    const claimed = bridge1.queue.claimNext({ workerId: bridge1.workerId, skipRequiresApproval: true });
    check('J1: a worker holds a lease on the claimed task', claimed?.id === submitted.task.task_id && claimed.status === 'RUNNING' && dispatches.length === 0);
    await new Promise((r) => setTimeout(r, 260));
    const { adapter: adapter2, dispatches: dispatches2 } = makeExecutingAdapter();
    const bridge2 = createNeuralBridge({ env, adapter: adapter2, dataDir, agentRegistryPath });
    const recovery = bridge2.recover();
    check('J2: a new worker recovers the expired lease', recovery.recoveredTaskIds.includes(submitted.task.task_id));
    await bridge2.idle();
    const recovered = bridge2.get(submitted.task.task_id);
    check('J3: the recovered task completes on the new worker', recovered.execution_status === 'COMPLETED' && dispatches2.filter((id) => id === submitted.task.task_id).length === 1);
    const capabilities = bridge2.status().capabilities;
    check('J4: durable mid-run resume is reported explicitly as unsupported', capabilities.durable_mid_run_resume === false && capabilities.resume_mode === 'requeue_from_start' && capabilities.resume_note.length > 0);
  }

  console.log('\nA/G. Matrix API routes with founder authentication');
  {
    const port = 4399;
    const tempRoot = makeDataDir('radar-nb-api-');
    const ws = makeWorkspace();
    const apiKey = `remRADARbyREMsince2019_${'b'.repeat(64)}`;
    const child = spawn(process.execPath, ['apps/matrix-api/server.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        CF_ACCESS_TEAM_DOMAIN: '',
        CF_ACCESS_AUD: '',
        CF_ACCESS_ALLOWED_EMAIL: '',
        RADARMATRIX_API_KEY: apiKey,
        RADARMATRIX_SESSION_SECRET: 's'.repeat(48),
        RADARMATRIX_MEMORY_DIR: join(tempRoot, 'memory'),
        RADARMATRIX_EXTENSION_REGISTRY: join(tempRoot, 'extensions.json'),
        RADARMATRIX_NEURAL_BRIDGE_DIR: join(tempRoot, 'neural-bridge'),
        RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ test_ws: ws }),
        CODEBUFF_API_KEY: '',
        FREEBUFF_WORKDIR: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d.toString(); });
    child.stderr.on('data', (d) => { output += d.toString(); });
    const base = `http://127.0.0.1:${port}`;
    async function waitForServer() {
      for (let i = 0; i < 80; i += 1) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`API did not start: ${output}`);
    }
    async function call(method, path, body, key = apiKey) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }
    try {
      await waitForServer();

      const unauth = await call('GET', '/api/runtime/tasks', undefined, null);
      check('G4: GET /api/runtime/tasks without credentials is rejected (401)', unauth.status === 401);
      const unauthSubmit = await call('POST', '/api/runtime/tasks', { workspace_id: 'test_ws', agent_id: 'radar_master_intelligence', task_description: 'unauthorized' }, 'wrong-key');
      check('G5: POST /api/runtime/tasks with a bad key is rejected (401)', unauthSubmit.status === 401);

      const status = await call('GET', '/api/runtime/status');
      check('A6: runtime status reports the adapter as not configured without CODEBUFF_API_KEY', status.status === 200 && status.body.data.adapter.configured === false && status.body.data.adapter.provider === 'freebuff');

      const submitted = await call('POST', '/api/runtime/tasks', {
        workspace_id: 'test_ws',
        agent_id: 'radar_master_intelligence',
        task_description: 'Inspect the RADARMatrix repository and propose one harmless documentation improvement.',
        context_reference: 'test/neural-bridge',
      });
      check('A7: POST /api/runtime/tasks accepts a Matrix task (201)', submitted.status === 201 && submitted.body?.success === true && submitted.body.data.task.execution_status === 'QUEUED');
      const taskId = submitted.body.data.task.task_id;
      const duplicate = await call('POST', '/api/runtime/tasks', {
        workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
        task_description: 'Inspect the RADARMatrix repository and propose one harmless documentation improvement.',
        context_reference: 'test/neural-bridge',
      });
      check('I3: a duplicate HTTP submission returns the same task (200, duplicate)', duplicate.status === 200 && duplicate.body.data.duplicate === true && duplicate.body.data.task.task_id === taskId);

      let detail = null;
      for (let i = 0; i < 40; i += 1) {
        const r = await call('GET', `/api/runtime/tasks/${taskId}`);
        detail = r.body?.data?.task;
        if (detail && ['COMPLETED', 'DEAD_LETTER', 'FAILED', 'CANCELLED'].includes(detail.execution_status)) break;
        await new Promise((r2) => setTimeout(r2, 150));
      }
      check('H6: without a provider key the task fails honestly (DEAD_LETTER, verification failed)', detail?.execution_status === 'DEAD_LETTER' && detail?.verification_result?.passed === false);
      check('H7: the failure message names the missing configuration, not a fake result', /CODEBUFF_API_KEY/.test(detail?.failure?.message || ''));
      check('F2: the failed task has no artifacts and no completion event', detail?.artifact_references?.length === 0 && !detail.event_sequence.some((e) => e.type === 'execution.completed'));

      const events = await call('GET', `/api/runtime/tasks/${taskId}/events`);
      check('D3: GET /api/runtime/tasks/:id/events returns the persisted lifecycle + canonical events', events.status === 200 && Array.isArray(events.body.data.event_sequence) && Array.isArray(events.body.data.lifecycle_log));
      const artifactList = await call('GET', `/api/runtime/tasks/${taskId}/artifacts`);
      check('E3: GET /api/runtime/tasks/:id/artifacts responds for a task with no artifacts', artifactList.status === 200 && Array.isArray(artifactList.body.data.artifact_references));
      const missingArtifact = await call('GET', `/api/runtime/tasks/${taskId}/artifacts/summary.md`);
      check('E4: a missing artifact is a 404, never fabricated', missingArtifact.status === 404);

      const writeTask = await call('POST', '/api/runtime/tasks', {
        workspace_id: 'test_ws', agent_id: 'radar_master_intelligence',
        task_description: 'Apply a documentation patch on the test branch',
        permission_scope: 'test_branch_write',
      });
      const writeId = writeTask.body.data.task.task_id;
      check('G6: write scope is held at the approval gate', writeTask.body.data.task.approval_state === 'pending');
      await new Promise((r) => setTimeout(r, 300));
      const stillQueued = await call('GET', `/api/runtime/tasks/${writeId}`);
      check('G7: the unapproved write task stays QUEUED', stillQueued.body.data.task.execution_status === 'QUEUED');
      const approved = await call('POST', `/api/runtime/tasks/${writeId}/approve`, {});
      check('G8: POST /api/runtime/tasks/:id/approve releases the approval gate', approved.status === 200 && approved.body.data.task.approval_state === 'approved');
      const rejected = await call('POST', `/api/runtime/tasks/${writeId}/reject`, {});
      check('G9: reject after approval is refused with a clear conflict', rejected.status === 409 && rejected.body.error.code === 'NOT_QUEUED');
    } finally {
      child.kill('SIGTERM');
    }
  }
} finally {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

console.log(`\nNeural Bridge test suite: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
