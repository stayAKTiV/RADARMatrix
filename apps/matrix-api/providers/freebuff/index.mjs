/**
 * RADARMatrix Neural Bridge — Freebuff execution adapter (v1.0.0).
 *
 * Execution path: the official, documented programmatic interface for Freebuff
 * agent runs is the `@codebuff/sdk` package (CodebuffClient + client.run).
 * Freebuff has no documented public cloud/agent HTTP API. This adapter uses
 * the SDK directly and reports honestly when it is not configured:
 *
 *   - CODEBUFF_API_KEY must be set on the Matrix API service. Without it the
 *     adapter reports configured: false and refuses to dispatch. It never
 *     fabricates a run, an event or a receipt.
 *   - Cancellation uses the SDK's AbortSignal (`signal` option on client.run).
 *   - The agent id comes from FREEBUFF_AGENT (default: the SDK README example
 *     `codebuff/base@0.0.16`). It is resolved by the SDK, not invented here.
 *   - Workspace context is a confined directory: RADARMATRIX_WORKSPACE_ROOTS
 *     (workspace_id -> absolute path) or FREEBUFF_WORKDIR. Paths outside the
 *     registered root are refused before the SDK is called.
 *   - Secret values from the process environment are redacted from prompts
 *     and from every event / receipt field.
 *   - Artifacts are collected from the workspace after the run (git status,
 *     git diff, agent output summary). Nothing is written to git.
 */

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const FREEBUFF_ADAPTER_VERSION = '1.0.0';
export const FREEbUFF_PROVIDER_ID = 'freebuff';

const DEFAULT_AGENT = 'codebuff/base@0.0.16';
const DEFAULT_MAX_STEPS = 20;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_OUTPUT_TEXT = 4000;

export class FreebuffAdapterError extends Error {
  constructor(code, message, status = 502, details = {}) {
    super(message);
    this.name = 'FreebuffAdapterError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

/** Replace every secret-like environment value with [REDACTED]. */
export function redactSecrets(value, env = process.env) {
  if (value === null || value === undefined) return value;
  const secrets = Object.entries(env)
    .filter(([key, secret]) => /(KEY|TOKEN|SECRET|PASSWORD|PASSCODE)/i.test(key) && typeof secret === 'string' && secret.length >= 8)
    .map(([, secret]) => secret);
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) {
    if (text.includes(secret)) text = text.split(secret).join('[REDACTED]');
  }
  return typeof value === 'string' ? text : text;
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function loadWorkspaceRoots(env) {
  const raw = env.RADARMATRIX_WORKSPACE_ROOTS;
  if (!raw) return {};
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return {}; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const roots = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' || !isAbsolute(value)) continue;
    if (!existsSync(value) || !statSync(value).isDirectory()) continue;
    roots[id] = resolve(value);
  }
  return roots;
}

function runGit(cwd, args) {
  return new Promise((resolvePromise) => {
    execFile('git', args, { cwd, timeout: 10000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        resolvePromise({ ok: false, stdout: String(stdout || ''), stderr: String(stderr || error.message || '') });
        return;
      }
      resolvePromise({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function parsePorcelain(stdout) {
  const files = [];
  for (const line of String(stdout || '').split('\n')) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim();
    const file = line.slice(3).trim();
    if (file) files.push({ path: file, status });
  }
  return files;
}

/** Extract readable text from an SDK RunState output. */
export function extractOutputText(output) {
  if (!output || typeof output !== 'object') return { type: 'unknown', text: '' };
  if (output.type === 'error') return { type: 'error', text: String(output.message || 'Unknown agent error') };
  if (output.type === 'structuredOutput') {
    return { type: 'structuredOutput', text: typeof output.value === 'string' ? output.value : JSON.stringify(output.value ?? null) };
  }
  if (output.type === 'lastMessage' || output.type === 'allMessages') {
    const messages = Array.isArray(output.value) ? output.value : [];
    const parts = [];
    for (const message of messages) {
      if (typeof message === 'string') { parts.push(message); continue; }
      if (!message || typeof message !== 'object') continue;
      if (typeof message.content === 'string') { parts.push(message.content); continue; }
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text);
        }
      }
    }
    return { type: output.type, text: parts.join('\n').trim().slice(0, 50000) };
  }
  return { type: String(output.type || 'unknown'), text: '' };
}

/** Map one SDK PrintModeEvent to a Matrix canonical event payload. */
export function mapSdkEvent(event, env = process.env) {
  if (!event || typeof event !== 'object') return null;
  switch (event.type) {
    case 'start':
      return { eventType: 'execution.started', data: { agentId: event.agentId || null, providerEvent: 'start' } };
    case 'text':
      return { eventType: 'progress.message', data: { text: redactSecrets(String(event.text || '').slice(0, MAX_OUTPUT_TEXT), env) } };
    case 'tool_call':
      return { eventType: 'progress.tool_call', data: { toolName: String(event.toolName || 'unknown'), toolCallId: event.toolCallId || null } };
    case 'tool_result':
      return { eventType: 'progress.tool_result', data: { toolName: String(event.toolName || 'unknown'), toolCallId: event.toolCallId || null, outputChars: typeof event.output === 'string' ? event.output.length : null } };
    case 'finish':
      return { eventType: 'progress.step_finished', data: { totalCost: typeof event.totalCost === 'number' ? event.totalCost : null } };
    case 'error':
      return { eventType: 'execution.error', data: { message: redactSecrets(String(event.message || 'Agent error').slice(0, 1000), env) } };
    case 'subagent_start':
      return { eventType: 'progress.tool_call', data: { toolName: `subagent:${event.agentType || 'unknown'}`, toolCallId: event.agentId || null } };
    case 'subagent_finish':
      return { eventType: 'progress.tool_result', data: { toolName: `subagent:${event.agentType || 'unknown'}`, toolCallId: event.agentId || null } };
    default:
      return { eventType: 'progress.message', data: { text: `[${String(event.type || 'event')}]`, providerEvent: String(event.type || 'unknown') } };
  }
}

export function loadFreebuffConfig(env = process.env, { workspaceRoot = process.cwd() } = {}) {
  const apiKey = String(env.CODEBUFF_API_KEY || '').trim();
  const roots = loadWorkspaceRoots(env);
  const fallback = env.FREEBUFF_WORKDIR ? resolve(env.FREEBUFF_WORKDIR) : resolve(workspaceRoot);
  const agent = String(env.FREEBUFF_AGENT || DEFAULT_AGENT).trim();
  const maxSteps = Number(env.FREEBUFF_MAX_STEPS || DEFAULT_MAX_STEPS);
  const timeoutMs = Number(env.FREEBUFF_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  return {
    apiKey,
    configured: apiKey.length > 0,
    agent,
    maxSteps: Number.isFinite(maxSteps) && maxSteps > 0 ? Math.min(Math.floor(maxSteps), 200) : DEFAULT_MAX_STEPS,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 1000 ? timeoutMs : DEFAULT_TIMEOUT_MS,
    roots,
    fallbackRoot: fallback,
  };
}

export function createFreebuffAdapter({ env = process.env, workspaceRoot = process.cwd(), sdkLoader = null, now = () => new Date(), fetchSdkVersion = null } = {}) {
  const config = loadFreebuffConfig(env, { workspaceRoot });
  const controllers = new Map();
  let sdkModule = null;
  let sdkLoadError = null;
  let sdkVersion = null;

  async function loadSdk() {
    if (sdkModule) return sdkModule;
    if (sdkLoader) {
      sdkModule = await sdkLoader();
      return sdkModule;
    }
    try {
      sdkModule = await import('@codebuff/sdk');
      if (!sdkVersion && fetchSdkVersion) sdkVersion = await fetchSdkVersion();
      return sdkModule;
    } catch (error) {
      sdkLoadError = `@codebuff/sdk could not be loaded: ${error.message}`;
      throw new FreebuffAdapterError('FREEBUFF_SDK_UNAVAILABLE', sdkLoadError, 503);
    }
  }

  function resolveWorkspaceRoot(workspaceId) {
    const registered = config.roots[workspaceId];
    if (registered) return registered;
    // A workspace id that is registered nowhere falls back to the configured
    // Freebuff work directory only when explicitly set, otherwise refuse so a
    // caller cannot pick an arbitrary directory.
    if (env.FREEBUFF_WORKDIR) return config.fallbackRoot;
    throw new FreebuffAdapterError('WORKSPACE_NOT_REGISTERED', `Contract workspace_id "${workspaceId}" is not registered in RADARMATRIX_WORKSPACE_ROOTS`, 403);
  }

  function status() {
    return {
      adapter: 'freebuff',
      adapterVersion: FREEBUFF_ADAPTER_VERSION,
      provider: FREEbUFF_PROVIDER_ID,
      interface: '@codebuff/sdk (CodebuffClient.run)',
      configured: config.configured,
      apiKeyPresent: config.configured,
      sdkRequired: '@codebuff/sdk',
      sdkInstalled: sdkModule !== null || (!sdkLoader ? existsSync(resolve(workspaceRoot, 'node_modules/@codebuff/sdk/package.json')) : true),
      sdkVersion: sdkLoader ? 'test-double' : readSdkVersion(),
      agent: config.agent,
      maxSteps: config.maxSteps,
      timeoutMs: config.timeoutMs,
      workspaceRoots: Object.keys(config.roots),
      fallbackWorkdirConfigured: Boolean(env.FREEBUFF_WORKDIR),
      reason: config.configured ? null : 'CODEBUFF_API_KEY is not set on the Matrix API service',
      sdkLoadError,
      at: now().toISOString(),
    };
  }

  function readSdkVersion() {
    try {
      const pkg = resolve(workspaceRoot, 'node_modules/@codebuff/sdk/package.json');
      if (!existsSync(pkg)) return null;
      return JSON.parse(readFileSync(pkg, 'utf8')).version || null;
    } catch { return null; }
  }

  /**
   * Dispatch one canonical task to Freebuff. Returns a structured receipt and
   * emits canonical progress events through onEvent. Never reports success
   * unless the SDK run returned a non-error output.
   */
  async function dispatch(task, { onEvent = () => {}, signal = null, previousRun = null, artifacts = true } = {}) {
    if (!config.configured) {
      throw new FreebuffAdapterError('FREEBUFF_NOT_CONFIGURED', 'CODEBUFF_API_KEY is not set on the Matrix API service. Freebuff execution is unavailable.', 503);
    }
    if (!task || !task.workspace_id || !task.task_id) {
      throw new FreebuffAdapterError('INVALID_TASK', 'A canonical task is required', 400);
    }
    const root = resolveWorkspaceRoot(task.workspace_id);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw new FreebuffAdapterError('WORKSPACE_NOT_AVAILABLE', `Workspace root is not a directory: ${task.workspace_id}`, 503);
    }
    const sdk = await loadSdk();
    if (typeof sdk.CodebuffClient !== 'function') {
      throw new FreebuffAdapterError('FREEBUFF_SDK_UNAVAILABLE', '@codebuff/sdk loaded but CodebuffClient is missing', 503);
    }

    const controller = new AbortController();
    controllers.set(task.task_id, controller);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, config.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const startedAt = now();
    const startedMs = Date.now();
    const events = [];
    const toolCalls = [];
    let providerEventCount = 0;
    let providerErrors = [];

    const before = await runGit(root, ['status', '--porcelain=v1']);
    const prompt = buildPrompt(task, env);
    let runState = null;
    let failure = null;

    try {
      const client = new sdk.CodebuffClient({ apiKey: config.apiKey, cwd: root });
      runState = await client.run({
        agent: config.agent,
        prompt,
        ...(previousRun ? { previousRun } : {}),
        maxAgentSteps: config.maxSteps,
        signal: controller.signal,
        handleEvent: (event) => {
          providerEventCount += 1;
          if (event && event.type === 'error') providerErrors.push(redactSecrets(String(event.message || 'error').slice(0, 500), env));
          const mapped = mapSdkEvent(event, env);
          if (!mapped) return;
          if (mapped.eventType === 'progress.tool_call') toolCalls.push(mapped.data.toolName);
          events.push({ ...mapped, providerEvent: event?.type || null });
          try { onEvent(mapped.eventType, mapped.data); } catch { /* listener failure must not break the run */ }
        },
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      controllers.delete(task.task_id);
    }

    const finishedAt = now();
    const latencyMs = Date.now() - startedMs;
    const after = artifacts ? await runGit(root, ['status', '--porcelain=v1']) : null;
    const filesBefore = new Map(parsePorcelain(before.stdout).map((f) => [f.path, f.status]));
    const filesChanged = parsePorcelain(after ? after.stdout : '').filter((f) => filesBefore.get(f.path) !== f.status || !filesBefore.has(f.path));

    const output = runState ? extractOutputText(runState.output) : { type: failure ? 'error' : 'unknown', text: '' };
    const cancelled = controller.signal.aborted && !timedOut && !failure;
    const ok = !failure && !timedOut && output.type !== 'error';

    const receipt = {
      receipt_id: `rcpt_${randomUUID()}`,
      adapter: 'freebuff',
      adapterVersion: FREEBUFF_ADAPTER_VERSION,
      task_id: task.task_id,
      execution_provider: task.execution_provider || 'freebuff',
      agent_requested: task.agent_id,
      agent_executed: config.agent,
      started_at: startedAt.toISOString(),
      finished_at: finishedAt.toISOString(),
      latency_ms: latencyMs,
      ok,
      provider_event_count: providerEventCount,
      provider_errors: providerErrors,
      output_type: output.type,
      output_chars: output.text.length,
      tool_calls: toolCalls,
      files_changed: filesChanged,
      error_code: failure ? 'FREEBUFF_RUN_FAILED' : timedOut ? 'FREEBUFF_TIMEOUT' : cancelled ? 'FREEBUFF_CANCELLED' : output.type === 'error' ? 'FREEBUFF_AGENT_ERROR' : null,
      error_message: failure ? redactSecrets(failure.slice(0, 1000), env) : timedOut ? 'Freebuff run exceeded the configured timeout' : output.type === 'error' ? redactSecrets(output.text.slice(0, 1000), env) : null,
      previous_run_used: Boolean(previousRun),
      secrets_redacted: true,
    };

    return {
      ok,
      receipt,
      outputText: redactSecrets(output.text, env),
      runState,
      filesChanged,
      events,
    };
  }

  /** Collect read-only artifacts from the workspace after the run. */
  async function collectArtifacts(task, { outputText = '' } = {}) {
    const root = resolveWorkspaceRoot(task.workspace_id);
    const artifacts = [];
    const push = (name, kind, content) => {
      const text = String(content ?? '');
      artifacts.push({ name, kind, content: text, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text) });
    };
    push('summary.md', 'summary', redactSecrets(outputText || '(no agent output captured)', env));
    const status = await runGit(root, ['status', '--porcelain=v1']);
    push('git-status.txt', 'diff', status.ok ? status.stdout : `git status unavailable: ${status.stderr}`);
    const diff = await runGit(root, ['diff', '--no-color']);
    push('changes.diff', 'diff', diff.ok ? diff.stdout : `git diff unavailable: ${diff.stderr}`);
    return artifacts;
  }

  function cancel(taskId) {
    const controller = controllers.get(taskId);
    if (!controller) return { cancelled: false, reason: 'no_active_run' };
    controller.abort();
    return { cancelled: true, reason: 'abort_signal_sent' };
  }

  return {
    provider: FREEbUFF_PROVIDER_ID,
    adapterVersion: FREEBUFF_ADAPTER_VERSION,
    configured: config.configured,
    status,
    loadSdk,
    dispatch,
    collectArtifacts,
    cancel,
    agent: config.agent,
  };
}

/** Build the Freebuff prompt from the Matrix task. No secrets are included. */
export function buildPrompt(task, env = process.env) {
  const context = task.context_reference && task.context_reference.kind !== 'none'
    ? `\nContext reference:\n${typeof task.context_reference.value === 'string' ? task.context_reference.value : JSON.stringify(task.context_reference.value)}\n`
    : '';
  const writeGuard = task.permission_scope === 'test_branch_write'
    ? '\nWrite operations are allowed only inside the current checkout. Do not commit, push, merge, deploy, publish, delete files or change credentials. Return a proposed patch as text.'
    : '\nThis task has read_only scope. Do not modify any file. Inspect only and return your answer as text.';
  const text = [
    `RADARMatrix task ${task.task_id} (workspace ${task.workspace_id}, agent ${task.agent_id}).`,
    writeGuard,
    '',
    'Task:',
    task.task_description,
    context,
  ].join('\n');
  return redactSecrets(text, env);
}
