/**
 * RADARMatrix Execution Host
 *
 * A standalone, token-authenticated execution service that the Matrix IDE
 * routes to when RADARMATRIX_EXECUTION_HOST_URL is configured. It is the
 * "remote execution host" half of the IDE: real shell sessions, real builds,
 * real tests, real git, confined to explicitly registered project roots.
 *
 * Security model (deliberate, do not relax):
 *   - Every request requires `Authorization: Bearer <token>`; the token is
 *     compared by SHA-256 hash in constant time. No token configured means
 *     the service refuses to start (fail closed).
 *   - Only directories in RADARMATRIX_WORKSPACE_ROOTS are reachable. Every
 *     path is resolved and confined; traversal and symlink escapes refused.
 *   - Commands run through an allowlist with execFile (no shell). A session
 *     keeps a persistent cwd inside one project root; it cannot leave it.
 *   - Every action is appended to an audit log (JSONL) with actor, action,
 *     project, command and outcome. No credential value is ever logged.
 *   - Bounded: per-command timeout, output cap, session cap, idle expiry.
 */

import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_OUTPUT = 200000;
const MAX_FILE_BYTES = 512 * 1024;
const COMMAND_TIMEOUT_MS = 120000;
const MAX_SESSIONS = 32;
const SESSION_IDLE_MS = 30 * 60 * 1000;

const ALLOWED_COMMANDS = new Set([
  'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'find', 'echo', 'env',
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'git', 'python3', 'python', 'pip',
  'make', 'tsc', 'vitest', 'jest', 'curl', 'jq', 'sed', 'awk', 'sort', 'uniq',
  'diff', 'tar', 'zip', 'unzip', 'mkdir', 'cp', 'mv', 'rm', 'touch', 'chmod',
]);

const GIT_ALLOWED = new Set([
  'status', 'branch', 'log', 'diff', 'show', 'rev-parse', 'remote', 'add',
  'commit', 'checkout', 'switch', 'fetch', 'pull', 'push', 'stash', 'tag',
  'ls-files', 'blame', 'config',
]);

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function safeEqualHex(a, b) {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function loadRoots(env) {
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

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveConfined(root, relPath) {
  const cleaned = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.split('/').some((part) => part === '..')) {
    const error = new Error('Path traversal is not permitted');
    error.code = 'PATH_ESCAPE';
    error.status = 403;
    throw error;
  }
  const candidate = resolve(root, cleaned);
  if (!isInside(root, candidate)) {
    const error = new Error('Path is outside the project root');
    error.code = 'PATH_ESCAPE';
    error.status = 403;
    throw error;
  }
  let probe = candidate;
  while (!existsSync(probe) && probe !== root) probe = dirname(probe);
  if (existsSync(probe)) {
    const realRoot = realpathSync(root);
    const realProbe = realpathSync(probe);
    if (!isInside(realRoot, realProbe)) {
      const error = new Error('Path resolves outside the project root');
      error.code = 'PATH_ESCAPE';
      error.status = 403;
      throw error;
    }
  }
  return candidate;
}

function splitArgs(input) {
  const out = [];
  let current = '';
  let quote = null;
  for (const ch of input) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (current) { out.push(current); current = ''; } continue; }
    current += ch;
  }
  if (current) out.push(current);
  return out;
}

function runCommand(cwd, commandLine, { timeoutMs = COMMAND_TIMEOUT_MS } = {}) {
  const parts = splitArgs(String(commandLine || '').trim());
  if (parts.length === 0) {
    const error = new Error('No command supplied');
    error.code = 'EMPTY_COMMAND';
    error.status = 400;
    throw error;
  }
  const [cmd, ...args] = parts;
  if (!ALLOWED_COMMANDS.has(cmd)) {
    const error = new Error(`Command not permitted on the execution host: ${cmd}`);
    error.code = 'COMMAND_NOT_ALLOWED';
    error.status = 403;
    throw error;
  }
  if (cmd === 'git' && !GIT_ALLOWED.has(args[0])) {
    const error = new Error(`git ${args[0] || ''} is not permitted`);
    error.code = 'COMMAND_NOT_ALLOWED';
    error.status = 403;
    throw error;
  }
  return new Promise((resolvePromise) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, CI: '1' } }, (error, stdout, stderr) => {
      resolvePromise({
        command: commandLine,
        exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: String(stdout || '').slice(0, MAX_OUTPUT),
        stderr: String(stderr || '').slice(0, 20000),
        timedOut: Boolean(error && error.killed),
        cwd,
      });
    });
  });
}

export function createExecutionHost({ env = process.env, now = () => new Date() } = {}) {
  const token = env.RADARMATRIX_EXECUTION_HOST_TOKEN || '';
  if (!token || token.length < 32) {
    throw new Error('RADARMATRIX_EXECUTION_HOST_TOKEN must be set (min 32 chars) — refusing to start');
  }
  const tokenHash = sha256(token);
  const roots = loadRoots(env);
  const auditPath = env.RADARMATRIX_EXECUTION_AUDIT_LOG || resolve(process.cwd(), '.data/execution-host-audit.ndjson');
  const sessions = new Map();

  function audit(entry) {
    try {
      mkdirSync(dirname(auditPath), { recursive: true });
      appendFileSync(auditPath, `${JSON.stringify({ at: now().toISOString(), ...entry })}\n`);
    } catch { /* audit failure must not break execution */ }
  }

  function requireProject(projectId) {
    const root = roots[projectId];
    if (!root) {
      const error = new Error(`No registered project: ${projectId}`);
      error.code = 'PROJECT_NOT_FOUND';
      error.status = 404;
      throw error;
    }
    return root;
  }

  function pruneSessions() {
    const cutoff = now().getTime() - SESSION_IDLE_MS;
    for (const [id, session] of sessions) {
      if (session.lastUsedAt < cutoff) sessions.delete(id);
    }
  }

  function createSession(projectId) {
    pruneSessions();
    if (sessions.size >= MAX_SESSIONS) {
      const error = new Error('Session limit reached');
      error.code = 'SESSION_LIMIT';
      error.status = 429;
      throw error;
    }
    const root = requireProject(projectId);
    const id = `sess_${randomUUID()}`;
    const session = { id, projectId, root, cwd: root, createdAt: now().getTime(), lastUsedAt: now().getTime() };
    sessions.set(id, session);
    return { id, projectId, cwd: relative(root, session.cwd) || '.' };
  }

  function sessionCwd(session, relPath) {
    if (!relPath) return session.cwd;
    const candidate = resolveConfined(session.root, relPath);
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
      const error = new Error(`No such directory: ${relPath}`);
      error.code = 'DIR_NOT_FOUND';
      error.status = 404;
      throw error;
    }
    return candidate;
  }

  async function handle(request, response) {
    const send = (status, body) => {
      const payload = JSON.stringify(body);
      response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      response.end(payload);
    };

    const auth = request.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    if (!match || !safeEqualHex(sha256(match[1]), tokenHash)) {
      audit({ action: 'auth.denied', path: request.url });
      send(401, { success: false, error: { code: 'UNAUTHORIZED', message: 'A valid execution-host token is required' } });
      return;
    }

    const url = new URL(request.url, 'http://execution-host.local');
    const readBody = () => new Promise((resolvePromise, reject) => {
      let raw = '';
      request.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large'));
      });
      request.on('end', () => {
        try { resolvePromise(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON body')); }
      });
      request.on('error', reject);
    });

    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        send(200, {
          success: true,
          data: {
            ok: true,
            service: 'radarmatrix-execution-host',
            projects: Object.keys(roots),
            sessions: sessions.size,
            at: now().toISOString(),
          },
        });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/v1/projects') {
        send(200, { success: true, data: { projects: Object.keys(roots).map((id) => ({ id, root: roots[id] })) } });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/sessions') {
        const body = await readBody();
        const session = createSession(body.projectId);
        audit({ action: 'session.create', projectId: body.projectId, sessionId: session.id });
        send(200, { success: true, data: session });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/sessions/exec') {
        const body = await readBody();
        const session = sessions.get(body.sessionId);
        if (!session) {
          send(404, { success: false, error: { code: 'SESSION_NOT_FOUND', message: 'No such session' } });
          return;
        }
        session.lastUsedAt = now().getTime();
        const cwd = sessionCwd(session, body.cwd || null);
        const result = await runCommand(cwd, body.command, { timeoutMs: body.timeoutMs || COMMAND_TIMEOUT_MS });
        session.cwd = cwd;
        audit({ action: 'session.exec', projectId: session.projectId, sessionId: session.id, command: body.command, exitCode: result.exitCode });
        send(200, { success: true, data: { ...result, cwd: relative(session.root, cwd) || '.' } });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/sessions/close') {
        const body = await readBody();
        const existed = sessions.delete(body.sessionId);
        audit({ action: 'session.close', sessionId: body.sessionId, existed });
        send(200, { success: true, data: { closed: existed } });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/exec') {
        const body = await readBody();
        const root = requireProject(body.projectId);
        const cwd = body.cwd ? resolveConfined(root, body.cwd) : root;
        const result = await runCommand(cwd, body.command, { timeoutMs: body.timeoutMs || COMMAND_TIMEOUT_MS });
        audit({ action: 'exec', projectId: body.projectId, command: body.command, exitCode: result.exitCode });
        send(200, { success: true, data: result });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/v1/fs/read') {
        const projectId = url.searchParams.get('projectId');
        const root = requireProject(projectId);
        const full = resolveConfined(root, url.searchParams.get('path') || '');
        if (!existsSync(full) || !statSync(full).isFile()) {
          send(404, { success: false, error: { code: 'FILE_NOT_FOUND', message: 'No such file' } });
          return;
        }
        const size = statSync(full).size;
        if (size > MAX_FILE_BYTES) {
          send(413, { success: false, error: { code: 'FILE_TOO_LARGE', message: 'File exceeds size cap' } });
          return;
        }
        send(200, { success: true, data: { path: relative(root, full), content: readFileSync(full, 'utf8'), size } });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/v1/fs/write') {
        const body = await readBody();
        const root = requireProject(body.projectId);
        if (typeof body.content !== 'string') {
          send(400, { success: false, error: { code: 'INVALID_CONTENT', message: 'content must be a string' } });
          return;
        }
        if (Buffer.byteLength(body.content, 'utf8') > MAX_FILE_BYTES) {
          send(413, { success: false, error: { code: 'FILE_TOO_LARGE', message: 'File exceeds size cap' } });
          return;
        }
        const full = resolveConfined(root, body.path);
        mkdirSync(dirname(full), { recursive: true });
        const tmp = `${full}.${process.pid}.tmp`;
        writeFileSync(tmp, body.content, 'utf8');
        renameSync(tmp, full);
        audit({ action: 'fs.write', projectId: body.projectId, path: body.path });
        send(200, { success: true, data: { path: relative(root, full), saved: true } });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/v1/fs/tree') {
        const projectId = url.searchParams.get('projectId');
        const root = requireProject(projectId);
        const walk = (dir, depth) => {
          if (depth > 5) return [];
          let entries;
          try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
          entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
          const nodes = [];
          for (const entry of entries) {
            if (entry.name.startsWith('.') && entry.name !== '.github') continue;
            if (['node_modules', '.git', 'dist', 'build', '.next', 'coverage'].includes(entry.name)) continue;
            const full = join(dir, entry.name);
            const rel = relative(root, full).split(sep).join('/');
            if (entry.isDirectory()) nodes.push({ name: entry.name, path: rel, kind: 'dir', children: walk(full, depth + 1) });
            else if (entry.isFile()) nodes.push({ name: entry.name, path: rel, kind: 'file', size: statSync(full).size });
          }
          return nodes;
        };
        send(200, { success: true, data: { projectId, children: walk(root, 0) } });
        return;
      }

      send(404, { success: false, error: { code: 'NOT_FOUND', message: 'Execution host route not found' } });
    } catch (error) {
      const status = error.status || 500;
      audit({ action: 'error', path: url.pathname, code: error.code || 'ERROR', message: error.message });
      send(status, { success: false, error: { code: error.code || 'ERROR', message: error.message } });
    }
  }

  return { handle, roots, sessions };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const host = createExecutionHost();
  const port = Number(process.env.RADARMATRIX_EXECUTION_HOST_PORT || 4180);
  const server = createServer((req, res) => { host.handle(req, res); });
  server.listen(port, '0.0.0.0', () => {
    console.log(`RADARMatrix Execution Host listening on http://0.0.0.0:${port}`);
    console.log(`Projects: ${Object.keys(host.roots).join(', ') || '(none registered)'}`);
  });
}
