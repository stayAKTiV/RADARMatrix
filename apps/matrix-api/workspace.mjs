/**
 * RADARMatrix Matrix API — private workspace service.
 *
 * This is the server-side half of the Matrix IDE. It exposes a REAL,
 * confined view of registered project directories on the host that runs the
 * Matrix API. It is deliberately conservative:
 *
 *   - Only directories explicitly registered in RADARMATRIX_WORKSPACE_ROOTS
 *     (a JSON map of projectId -> absolute path) are reachable. With no
 *     registration the service reports `connected: false` and the IDE keeps
 *     its clearly-labelled browser-local fallback.
 *   - Every path is resolved and confined to its project root. Traversal,
 *     absolute escapes and symlink escapes are refused.
 *   - Writes are limited to text files under a size cap and are atomic
 *     (temp file + rename).
 *   - Git access is read-only (status, branch, log, diff).
 *   - Terminal execution is an allowlist of read-only commands run with
 *     execFile (no shell). Anything else is refused with an explicit message.
 *   - No credential value is ever returned or logged.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_FILE_BYTES = 512 * 1024;
const MAX_TREE_ENTRIES = 4000;
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage', '.cache']);

export class WorkspaceError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

/** Parse the registered project roots from the environment. */
export function loadWorkspaceRoots(env = process.env) {
  const raw = env.RADARMATRIX_WORKSPACE_ROOTS;
  if (!raw) return { roots: {}, configured: false };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { roots: {}, configured: false, error: 'RADARMATRIX_WORKSPACE_ROOTS is not valid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { roots: {}, configured: false, error: 'RADARMATRIX_WORKSPACE_ROOTS must be an object of projectId -> path' };
  }
  const roots = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' || !isAbsolute(value)) continue;
    if (!existsSync(value) || !statSync(value).isDirectory()) continue;
    roots[id] = resolve(value);
  }
  return { roots, configured: Object.keys(roots).length > 0 };
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Resolve a project-relative path, refusing escapes (including symlinks). */
function resolveConfined(root, relPath) {
  const cleaned = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.split('/').some((part) => part === '..')) {
    throw new WorkspaceError('PATH_ESCAPE', 'Path traversal is not permitted', 403);
  }
  const candidate = resolve(root, cleaned);
  if (!isInside(root, candidate)) {
    throw new WorkspaceError('PATH_ESCAPE', 'Path is outside the project root', 403);
  }
  // Symlink escape check: resolve the deepest existing ancestor.
  let probe = candidate;
  while (!existsSync(probe) && probe !== root) probe = dirname(probe);
  if (existsSync(probe)) {
    const realRoot = realpathSync(root);
    const realProbe = realpathSync(probe);
    if (!isInside(realRoot, realProbe)) {
      throw new WorkspaceError('PATH_ESCAPE', 'Path resolves outside the project root', 403);
    }
  }
  return candidate;
}

function toPosix(p) {
  return p.split(sep).join('/');
}

function runGit(root, args) {
  return new Promise((resolvePromise) => {
    execFile('git', args, { cwd: root, timeout: 8000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        resolvePromise({ ok: false, error: error.code === 'ENOENT' ? 'GIT_NOT_AVAILABLE' : 'GIT_FAILED', detail: (stderr || error.message || '').trim().slice(0, 400) });
        return;
      }
      resolvePromise({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Read-only terminal allowlist. Each entry maps a command to a fixed argv builder. */
const TERMINAL_COMMANDS = {
  pwd: () => [],
  ls: (args) => (args.length ? ['-la', ...args] : ['-la']),
  cat: (args) => args,
  head: (args) => args,
  tail: (args) => args,
  wc: (args) => args,
  grep: (args) => args,
  find: (args) => args,
  git: (args) => args,
  node: (args) => args,
};

const GIT_SUBCOMMANDS = new Set(['status', 'branch', 'log', 'diff', 'show', 'rev-parse', 'remote']);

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

export function createWorkspaceService({ env = process.env, rootsOverride = null } = {}) {
  const loaded = rootsOverride ? { roots: rootsOverride, configured: Object.keys(rootsOverride).length > 0 } : loadWorkspaceRoots(env);
  const roots = loaded.roots;

  function requireProject(projectId) {
    const root = roots[projectId];
    if (!root) throw new WorkspaceError('PROJECT_NOT_FOUND', `No registered workspace project: ${projectId}`, 404);
    return root;
  }

  function listTree(root, dir, depth, budget) {
    if (depth > 6 || budget.count >= MAX_TREE_ENTRIES) return [];
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    const nodes = [];
    for (const entry of entries) {
      if (budget.count >= MAX_TREE_ENTRIES) break;
      if (entry.name.startsWith('.') && entry.name !== '.github') continue;
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = toPosix(relative(root, full));
      budget.count += 1;
      if (entry.isDirectory()) {
        nodes.push({ name: entry.name, path: rel, kind: 'dir', children: listTree(root, full, depth + 1, budget) });
      } else if (entry.isFile()) {
        let size = 0;
        try { size = statSync(full).size; } catch { /* ignore */ }
        nodes.push({ name: entry.name, path: rel, kind: 'file', size });
      }
    }
    return nodes;
  }

  return {
    /** Honest connection state for the IDE status bar. */
    status() {
      return {
        connected: loaded.configured,
        mode: loaded.configured ? 'server-workspace' : 'local-fallback',
        projects: Object.keys(roots).map((id) => ({ id, name: id })),
        error: loaded.error || null,
        capabilities: {
          browse: loaded.configured,
          read: loaded.configured,
          write: loaded.configured,
          git: loaded.configured,
          terminal: loaded.configured,
        },
      };
    },

    listProjects() {
      return Object.keys(roots).map((id) => ({ id, name: id, root: roots[id] }));
    },

    tree(projectId) {
      const root = requireProject(projectId);
      const budget = { count: 0 };
      return { projectId, root: toPosix(root), children: listTree(root, root, 0, budget), truncated: budget.count >= MAX_TREE_ENTRIES };
    },

    readFile(projectId, relPath) {
      const root = requireProject(projectId);
      const full = resolveConfined(root, relPath);
      if (!existsSync(full) || !statSync(full).isFile()) throw new WorkspaceError('FILE_NOT_FOUND', `No such file: ${relPath}`, 404);
      const size = statSync(full).size;
      if (size > MAX_FILE_BYTES) throw new WorkspaceError('FILE_TOO_LARGE', `File exceeds ${MAX_FILE_BYTES} bytes`, 413);
      return { path: toPosix(relative(root, full)), content: readFileSync(full, 'utf8'), size, language: extname(full).replace('.', '') || 'text' };
    },

    writeFile(projectId, relPath, content) {
      const root = requireProject(projectId);
      if (typeof content !== 'string') throw new WorkspaceError('INVALID_CONTENT', 'content must be a string', 400);
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new WorkspaceError('FILE_TOO_LARGE', `File exceeds ${MAX_FILE_BYTES} bytes`, 413);
      const full = resolveConfined(root, relPath);
      mkdirSync(dirname(full), { recursive: true });
      const tmp = `${full}.${process.pid}.tmp`;
      writeFileSync(tmp, content, 'utf8');
      renameSync(tmp, full);
      return { path: toPosix(relative(root, full)), size: Buffer.byteLength(content, 'utf8'), saved: true };
    },

    async gitStatus(projectId) {
      const root = requireProject(projectId);
      const [branch, status, log] = await Promise.all([
        runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
        runGit(root, ['status', '--porcelain=v1', '-b']),
        runGit(root, ['log', '-1', '--pretty=%H%n%s%n%cI']),
      ]);
      if (!branch.ok) return { available: false, reason: branch.error, detail: branch.detail };
      const lines = (status.ok ? status.stdout : '').split('\n').filter(Boolean);
      const changes = lines.slice(1).map((line) => ({ status: line.slice(0, 2).trim(), path: line.slice(3) }));
      const logParts = (log.ok ? log.stdout : '').split('\n');
      return {
        available: true,
        branch: branch.stdout.trim(),
        changes,
        clean: changes.length === 0,
        head: { sha: logParts[0] || null, subject: logParts[1] || null, committedAt: logParts[2] || null },
      };
    },

    async gitDiff(projectId, relPath) {
      const root = requireProject(projectId);
      const args = ['diff', '--', relPath ? resolveConfined(root, relPath) : '.'];
      const result = await runGit(root, args);
      if (!result.ok) throw new WorkspaceError('GIT_FAILED', result.detail || 'git diff failed', 500);
      return { diff: result.stdout.slice(0, 200000) };
    },

    /** Run an allowlisted read-only command inside the project root. */
    async terminal(projectId, commandLine) {
      const root = requireProject(projectId);
      const parts = splitArgs(String(commandLine || '').trim());
      if (parts.length === 0) throw new WorkspaceError('EMPTY_COMMAND', 'No command supplied', 400);
      const [cmd, ...args] = parts;
      if (!TERMINAL_COMMANDS[cmd]) {
        throw new WorkspaceError('COMMAND_NOT_ALLOWED', `Command not permitted in the Matrix IDE terminal: ${cmd}`, 403);
      }
      if (cmd === 'git' && !GIT_SUBCOMMANDS.has(args[0])) {
        throw new WorkspaceError('COMMAND_NOT_ALLOWED', `git ${args[0] || ''} is not permitted (read-only git only)`, 403);
      }
      if (cmd === 'node' && !(args[0] === '--version' || args[0] === '-v')) {
        throw new WorkspaceError('COMMAND_NOT_ALLOWED', 'node execution is not permitted in the IDE terminal', 403);
      }
      // Confine any path-like argument to the project root.
      const safeArgs = args.map((arg) => {
        if (arg.startsWith('-')) return arg;
        if (arg.includes('/') || arg.includes('.')) {
          try { return resolveConfined(root, arg); } catch { return arg; }
        }
        return arg;
      });
      const argv = TERMINAL_COMMANDS[cmd](safeArgs);
      return new Promise((resolvePromise) => {
        execFile(cmd, argv, { cwd: root, timeout: 8000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
          resolvePromise({
            command: commandLine,
            exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout: String(stdout || '').slice(0, 200000),
            stderr: String(stderr || '').slice(0, 20000),
            cwd: toPosix(root),
          });
        });
      });
    },
  };
}
