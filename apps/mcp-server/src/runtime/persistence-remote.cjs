'use strict';

/**
 * RADARMatrix Remote D1/R2 Adapters via Wrangler CLI (Phase 3b)
 *
 * Bridges the local backup engine (persistence-backup.cjs) to real
 * Cloudflare D1 + R2 without a deployed Worker: every operation shells out
 * to the `wrangler` CLI (`d1 execute --remote --json`, `r2 object put/get`)
 * and adapts the results to the exact shapes the engine expects:
 *
 *   - createWranglerD1({ database, config }) -> D1Binding-shaped
 *     { prepare(sql).bind(...).all()/.first()/.run() } for exportSnapshot()
 *     and restoreSnapshot(). restoreSnapshot() issues DELETE + INSERT per
 *     row; each becomes one `d1 execute --remote` call (staging-scale data;
 *     production-scale restores should use `wrangler d1 export/import` or a
 *     Worker binding instead — see docs/PERSISTENCE-CANONICAL-D1-ADR.md).
 *   - createWranglerR2Sink({ bucket, config }) -> { put(key, body), get(key) }
 *     satisfying the engine's sink interface via temp files + `r2 object`.
 *
 * Safety rules (do not relax):
 *   - Credentials come ONLY from the operator's wrangler session
 *     (`wrangler login` or CLOUDFLARE_API_TOKEN in the shell environment).
 *     This module never reads, stores, or logs credential values.
 *   - Every wrangler failure throws RemotePersistenceError with the CLI's
 *     stderr tail attached for diagnosis; nothing fails silently.
 *   - Values are bound as SQL literals ONLY through sqliteQuote() escaping
 *     (single-quote doubling) because `d1 execute` has no parameter binding;
 *     identifiers (table/column names) come from the engine's fixed managed
 *     table list and row keys, never from user input. This path is for the
 *     founder-run staging drill; the Worker binding path remains canonical
 *     for production.
 *
 * The `run` injection seam exists solely so tests can substitute a fake
 * wrangler executable (node:sqlite-backed) and verify this adapter without
 * Cloudflare credentials. Production callers use the real CLI.
 */

const { execFileSync } = require('node:child_process');
const { writeFileSync, readFileSync, mkdtempSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

class RemotePersistenceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RemotePersistenceError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Default runner: execute wrangler, return stdout. Throws with stderr tail. */
function defaultRun(args, { timeoutMs = 120000 } = {}) {
  try {
    return execFileSync('wrangler', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const stderr = String(error.stderr || '').trim();
    const stdout = String(error.stdout || '').trim();
    throw new RemotePersistenceError('WRANGLER_FAILED', `wrangler ${args.slice(0, 2).join(' ')} failed: ${(stderr || stdout || error.message).split('\n').slice(-3).join(' ')}`, {
      wranglerArgs: args.slice(0, 3),
      stderrTail: stderr.split('\n').slice(-5).join('\n'),
    });
  }
}

/** Escape a JS value as a SQLite literal (for d1 execute, which cannot bind). */
function sqliteQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RemotePersistenceError('UNSAFE_VALUE', `Non-finite number cannot be bound: ${value}`);
    return String(value);
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Parse `wrangler d1 execute --json` output: [{ results: [...], success, meta }]. */
function parseD1Json(stdout, sql) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new RemotePersistenceError('WRANGLER_OUTPUT_UNPARSEABLE', `wrangler d1 execute output was not JSON for SQL: ${sql.slice(0, 80)}`);
  }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!entry || entry.success === false) {
    throw new RemotePersistenceError('D1_QUERY_FAILED', `D1 query failed for SQL: ${sql.slice(0, 120)}`, { result: entry });
  }
  return entry;
}

/**
 * Create a D1Binding-shaped adapter backed by `wrangler d1 execute --remote`.
 * @param {object} options
 * @param {string} options.database D1 database name (e.g. radarmatrix-staging)
 * @param {string} [options.config] path to wrangler config (relative to cwd)
 * @param {string} [options.cwd] working directory for wrangler invocations
 * @param {Function} [options.run] injected CLI runner (tests only)
 */
function createWranglerD1({ database, config = null, cwd = process.cwd(), run = defaultRun } = {}) {
  if (typeof database !== 'string' || database.trim().length === 0) {
    throw new RemotePersistenceError('DATABASE_REQUIRED', 'A D1 database name is required for the remote adapter');
  }
  const baseArgs = ['d1', 'execute', database, '--remote', '--json'];
  if (config) baseArgs.push('--config', config);

  function execute(sql) {
    const stdout = run([...baseArgs, '--command', sql], { cwd });
    return parseD1Json(stdout, sql);
  }

  return {
    database,
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...bindValues) { values = bindValues; return statement; },
        async run() {
          const finalSql = values.length ? interpolate(sql, values) : sql;
          const entry = execute(finalSql);
          return { success: true, meta: { changes: Number(entry.meta?.changes ?? 0) } };
        },
        async all() {
          const finalSql = values.length ? interpolate(sql, values) : sql;
          const entry = execute(finalSql);
          return { results: entry.results || [], success: true };
        },
        async first(column) {
          const finalSql = values.length ? interpolate(sql, values) : sql;
          const entry = execute(finalSql);
          const row = (entry.results || [])[0] || null;
          if (!row) return null;
          return column ? row[column] : row;
        },
      };
      return statement;
    },
    async batch() {
      throw new RemotePersistenceError('BATCH_UNSUPPORTED', 'batch() is not supported by the wrangler-CLI adapter; statements run sequentially');
    },
    async exec(sql) {
      execute(sql);
    },
  };
}

/** Replace ? placeholders with quoted literals, in order. */
function interpolate(sql, values) {
  let i = 0;
  return sql.replace(/\?/g, () => {
    if (i >= values.length) throw new RemotePersistenceError('BIND_MISMATCH', `Not enough bound values for SQL: ${sql.slice(0, 80)}`);
    return sqliteQuote(values[i++]);
  });
}

/**
 * Create an R2 sink backed by `wrangler r2 object put/get`.
 * Bodies round-trip through temp files (outside the repo).
 */
function createWranglerR2Sink({ bucket, config = null, cwd = process.cwd(), run = defaultRun } = {}) {
  if (typeof bucket !== 'string' || bucket.trim().length === 0) {
    throw new RemotePersistenceError('BUCKET_REQUIRED', 'An R2 bucket name is required for the remote sink');
  }
  const cfgArgs = config ? ['--config', config] : [];

  return {
    bucket,
    async put(key, body) {
      const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-r2-put-'));
      try {
        const file = join(dir, 'object.json');
        writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
        run(['r2', 'object', 'put', `${bucket}/${key}`, '--file', file, ...cfgArgs], { cwd });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async get(key) {
      const dir = mkdtempSync(join(tmpdir(), 'radarmatrix-r2-get-'));
      try {
        const file = join(dir, 'object.json');
        run(['r2', 'object', 'get', `${bucket}/${key}`, '--file', file, ...cfgArgs], { cwd });
        if (!existsSync(file)) return null;
        return readFileSync(file, 'utf8');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

module.exports = {
  RemotePersistenceError,
  createWranglerD1,
  createWranglerR2Sink,
  sqliteQuote,
  parseD1Json,
  defaultRun,
};
