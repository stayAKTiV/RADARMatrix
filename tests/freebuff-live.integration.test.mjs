/**
 * RADAR Neural Bridge — LIVE Freebuff end-to-end demonstration.
 *
 * This is the only test that runs a real Freebuff agent. It requires:
 *   CODEBUFF_API_KEY       API key for the documented @codebuff/sdk interface
 *   RADARMATRIX_WORKSPACE_ROOTS  JSON map of workspace_id -> path (or FREEBUFF_WORKDIR)
 *
 * Without CODEBUFF_API_KEY it does NOT simulate anything. It prints an
 * explicit SKIPPED line, states that live execution is not verified, and
 * exits 0 so CI stays honest instead of green-washing a mock.
 *
 * The task is the dedicated demonstration task:
 *   "Inspect the RADARMatrix repository, identify one harmless documentation
 *    improvement, produce a proposed patch and return a summary."
 * on a disposable git checkout with a dedicated test branch. Nothing is
 * committed, merged or deployed.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFreebuffAdapter } from '../apps/matrix-api/providers/freebuff/index.mjs';
import { createNeuralBridge } from '../apps/matrix-api/neural-bridge.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

if (!process.env.CODEBUFF_API_KEY) {
  console.log('SKIPPED: live Freebuff execution NOT verified — CODEBUFF_API_KEY is not set on this service.');
  console.log('Set CODEBUFF_API_KEY (and RADARMATRIX_WORKSPACE_ROOTS) and run: npm run test:neural-bridge:live');
  process.exit(0);
}

const workDir = mkdtempSync(join(tmpdir(), 'radar-nb-live-'));
const workspace = join(workDir, 'repo');
const dataDir = join(workDir, 'bridge');
let exitCode = 0;

try {
  // Disposable copy of the repository on a dedicated test branch.
  cpSync(repoRoot, workspace, {
    recursive: true,
    filter: (src) => !/(node_modules|\.git|\.data|dist)(\/|\\|$)/.test(src.slice(repoRoot.length).replace(/\\/g, '/')),
  });
  execFileSync('git', ['init', '-q', '-b', 'test/radar-neural-bridge-v1'], { cwd: workspace });
  execFileSync('git', ['config', 'user.email', 'founder@remradar.com'], { cwd: workspace });
  execFileSync('git', ['config', 'user.name', 'RADARMatrix'], { cwd: workspace });
  execFileSync('git', ['add', '.'], { cwd: workspace });
  execFileSync('git', ['commit', '-q', '-m', 'test branch baseline'], { cwd: workspace });

  const env = {
    ...process.env,
    RADARMATRIX_WORKSPACE_ROOTS: JSON.stringify({ radarmatrix: workspace }),
  };
  const adapter = createFreebuffAdapter({ env, workspaceRoot: repoRoot });
  const bridge = createNeuralBridge({ env, adapter, dataDir, agentRegistryPath: join(repoRoot, 'apps/agent-skills/agent-registry.json') });

  console.log('Live Freebuff adapter status:', JSON.stringify(adapter.status()));
  const submitted = bridge.submit({
    workspace_id: 'radarmatrix',
    agent_id: 'radar_master_intelligence',
    task_description: 'Inspect the RADARMatrix repository, identify one harmless documentation improvement, produce a proposed patch and return a summary.',
    context_reference: 'Dedicated test branch test/radar-neural-bridge-v1. Do not commit, push, merge or deploy.',
    permission_scope: 'read_only',
  });
  console.log(`Submitted Matrix task ${submitted.task.task_id}`);
  await bridge.idle();
  const task = bridge.get(submitted.task.task_id);
  const lesson = {
    task_id: task.task_id,
    execution_status: task.execution_status,
    verification_passed: task.verification_result?.passed ?? null,
    events: task.event_sequence.map((e) => e.type),
    artifacts: task.artifact_references.map((a) => a.name),
    receipt: task.verification_result?.receipt || null,
  };
  console.log('LIVE EVIDENCE:', JSON.stringify(lesson, null, 2));
  if (task.execution_status !== 'COMPLETED' || task.verification_result?.passed !== true) {
    console.error('Live task did not complete with a passing verification receipt.');
    exitCode = 1;
  } else {
    for (const ref of task.artifact_references) {
      const artifact = bridge.readArtifact(task.task_id, ref.name);
      console.log(`\n--- artifact ${artifact.name} (${artifact.bytes} bytes) ---\n${artifact.content.slice(0, 4000)}`);
    }
  }
} catch (error) {
  console.error('Live Freebuff test failed:', error);
  exitCode = 1;
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
process.exitCode = exitCode;
