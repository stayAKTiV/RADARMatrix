/**
 * RADARMatrix Matrix API — remote execution host client.
 *
 * When RADARMATRIX_EXECUTION_HOST_URL and RADARMATRIX_EXECUTION_HOST_TOKEN
 * are configured, the Matrix IDE routes terminal, file and tree operations
 * to the execution host (apps/execution-host/server.mjs) instead of the
 * local workspace service. When they are not configured the client reports
 * `configured: false` and the IDE keeps its local path — it never pretends
 * a remote host exists.
 */

const DEFAULT_TIMEOUT_MS = 150000;

export class RemoteExecutionError extends Error {
  constructor(code, message, status = 502, details = {}) {
    super(message);
    this.name = 'RemoteExecutionError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

export function loadRemoteExecutionConfig(env = process.env) {
  const url = String(env.RADARMATRIX_EXECUTION_HOST_URL || '').trim().replace(/\/$/, '');
  const token = String(env.RADARMATRIX_EXECUTION_HOST_TOKEN || '').trim();
  if (!url || !token) return { configured: false, url: null, token: null };
  let parsed;
  try { parsed = new URL(url); } catch { return { configured: false, url: null, token: null, error: 'RADARMATRIX_EXECUTION_HOST_URL is not a valid URL' }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { configured: false, url: null, token: null, error: 'RADARMATRIX_EXECUTION_HOST_URL must be http(s)' };
  }
  return { configured: true, url, token };
}

export function createRemoteExecutionClient({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = loadRemoteExecutionConfig(env);

  async function call(method, path, body = null, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (!config.configured) {
      throw new RemoteExecutionError('REMOTE_HOST_NOT_CONFIGURED', 'No remote execution host is configured', 503);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(`${config.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${config.token}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      throw new RemoteExecutionError('REMOTE_HOST_UNREACHABLE', `Execution host unreachable: ${error.message}`, 502);
    }
    clearTimeout(timer);
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok || !payload || payload.success !== true) {
      const code = payload?.error?.code || 'REMOTE_HOST_ERROR';
      const message = payload?.error?.message || `Execution host returned HTTP ${response.status}`;
      throw new RemoteExecutionError(code, message, response.status === 401 ? 502 : response.status);
    }
    return payload.data;
  }

  return {
    configured: config.configured,
    url: config.url,
    error: config.error || null,

    async health() {
      if (!config.configured) return { configured: false, reachable: false, reason: 'REMOTE_HOST_NOT_CONFIGURED' };
      try {
        const data = await call('GET', '/health', null, { timeoutMs: 8000 });
        return { configured: true, reachable: true, projects: data.projects || [], sessions: data.sessions || 0 };
      } catch (error) {
        return { configured: true, reachable: false, reason: error.code || 'REMOTE_HOST_UNREACHABLE', message: error.message };
      }
    },

    listProjects: () => call('GET', '/v1/projects'),
    createSession: (projectId) => call('POST', '/v1/sessions', { projectId }),
    execInSession: (sessionId, command, opts = {}) => call('POST', '/v1/sessions/exec', { sessionId, command, ...opts }),
    closeSession: (sessionId) => call('POST', '/v1/sessions/close', { sessionId }),
    exec: (projectId, command, opts = {}) => call('POST', '/v1/exec', { projectId, command, ...opts }),
    readFile: (projectId, path) => call('GET', `/v1/fs/read?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`),
    writeFile: (projectId, path, content) => call('POST', '/v1/fs/write', { projectId, path, content }),
    tree: (projectId) => call('GET', `/v1/fs/tree?projectId=${encodeURIComponent(projectId)}`),
  };
}
