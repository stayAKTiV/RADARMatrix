const ALLOWED_TOOLKITS = Object.freeze(['github', 'gmail', 'cloudflare']);
const READ_ONLY_TAGS = Object.freeze(['readOnlyHint']);
const FOUNDER_USER_ID = 'radarmatrix-founder';

function bridgeError(code, status, publicMessage) {
  const error = new Error(publicMessage);
  error.name = 'ComposioBridgeError';
  error.code = code;
  error.status = status;
  error.publicMessage = publicMessage;
  return error;
}

function normalizeResult(result) {
  return {
    resultType: result?.resultType || result?.result_type || 'unknown',
    data: result?.data ?? null,
    error: typeof result?.error === 'string' ? result.error : null,
    logId: result?.logId || result?.log_id || null,
  };
}

/**
 * Server-only Composio session bridge.
 * Founder identity is fixed; only GitHub, Gmail and Cloudflare are exposed.
 * The session is read-only. API keys and MCP headers never leave this process.
 */
export function createComposioBridge({ env = process.env, ComposioClass = null } = {}) {
  let sessionPromise = null;
  let sessionCreatedAt = null;

  function status() {
    return {
      configured: typeof env.COMPOSIO_API_KEY === 'string' && env.COMPOSIO_API_KEY.trim().length > 0,
      sessionReady: Boolean(sessionPromise && sessionCreatedAt),
      userId: FOUNDER_USER_ID,
      toolkits: [...ALLOWED_TOOLKITS],
      accessMode: 'read_only',
      allowedTags: [...READ_ONLY_TAGS],
      mcpSession: true,
    };
  }

  async function getSession() {
    const apiKey = typeof env.COMPOSIO_API_KEY === 'string' ? env.COMPOSIO_API_KEY.trim() : '';
    if (!apiKey) throw bridgeError('COMPOSIO_NOT_CONFIGURED', 503, 'COMPOSIO_API_KEY is not configured on the RADARMatrix API service.');
    if (!sessionPromise) {
      sessionPromise = (async () => {
        const Sdk = ComposioClass || (await import('@composio/core')).Composio;
        const client = new Sdk({ apiKey });
        return client.sessions.create(FOUNDER_USER_ID, {
          toolkits: [...ALLOWED_TOOLKITS],
          tags: { enabled: [...READ_ONLY_TAGS] },
          mcp: true,
        });
      })().then((session) => {
        sessionCreatedAt = new Date().toISOString();
        return session;
      }).catch(() => {
        sessionPromise = null;
        sessionCreatedAt = null;
        throw bridgeError('COMPOSIO_SESSION_FAILED', 502, 'Composio could not create a session. Check the project API key permissions and Composio project status.');
      });
    }
    return sessionPromise;
  }

  async function initialize() {
    const session = await getSession();
    return {
      initialized: true,
      sessionId: session.sessionId || session.id || null,
      createdAt: sessionCreatedAt,
      toolkits: [...ALLOWED_TOOLKITS],
      accessMode: 'read_only',
      mcpSession: Boolean(session.mcp?.url),
      // Intentionally omit session.mcp.url and session.mcp.headers; headers carry credentials.
    };
  }

  async function search(query) {
    if (typeof query !== 'string' || query.trim().length < 3 || query.trim().length > 500) {
      throw bridgeError('INVALID_COMPOSIO_QUERY', 400, 'query must contain between 3 and 500 characters.');
    }
    const session = await getSession();
    let result;
    try {
      result = await session.executeMeta('COMPOSIO_SEARCH_TOOLS', { queries: [{ use_case: query.trim() }] });
    } catch {
      throw bridgeError('COMPOSIO_SEARCH_FAILED', 502, 'Composio tool discovery failed. Verify session tool-execution permissions.');
    }
    const normalized = normalizeResult(result);
    if (normalized.resultType !== 'completed') throw bridgeError('COMPOSIO_SEARCH_FAILED', 502, 'Composio tool discovery did not complete successfully.');
    return normalized;
  }

  async function execute(toolSlug, args = {}) {
    if (typeof toolSlug !== 'string' || !/^[A-Z][A-Z0-9_]{2,100}$/.test(toolSlug)) {
      throw bridgeError('INVALID_COMPOSIO_TOOL', 400, 'tool_slug must be a valid uppercase Composio tool slug.');
    }
    const prefix = toolSlug.split('_', 1)[0].toLowerCase();
    if (!ALLOWED_TOOLKITS.includes(prefix)) throw bridgeError('COMPOSIO_TOOLKIT_BLOCKED', 403, 'This toolkit is not enabled for RADARMatrix.');
    if (!args || typeof args !== 'object' || Array.isArray(args) || Buffer.byteLength(JSON.stringify(args)) > 64 * 1024) {
      throw bridgeError('INVALID_COMPOSIO_ARGUMENTS', 400, 'arguments must be a JSON object no larger than 64 KB.');
    }
    const session = await getSession();
    let result;
    try {
      result = await session.execute(toolSlug, args);
    } catch {
      throw bridgeError('COMPOSIO_EXECUTION_FAILED', 502, 'Composio execution failed or the connected account needs authorization.');
    }
    const normalized = normalizeResult(result);
    if (normalized.resultType !== 'completed') throw bridgeError('COMPOSIO_EXECUTION_FAILED', 502, 'Composio execution did not complete successfully.');
    return normalized;
  }

  async function connect(toolkits = ALLOWED_TOOLKITS) {
    if (!Array.isArray(toolkits) || toolkits.length === 0 || toolkits.some((item) => typeof item !== 'string' || !ALLOWED_TOOLKITS.includes(item.toLowerCase()))) {
      throw bridgeError('INVALID_COMPOSIO_TOOLKITS', 400, 'toolkits must be a non-empty list selected from GitHub, Gmail and Cloudflare.');
    }
    const requested = [...new Set(toolkits.map((item) => item.toLowerCase()))];
    const session = await getSession();
    let result;
    try {
      result = await session.executeMeta('COMPOSIO_MANAGE_CONNECTIONS', { toolkits: requested });
    } catch {
      throw bridgeError('COMPOSIO_CONNECTION_FAILED', 502, 'Composio could not prepare the account connection. Check session tool-execution permissions.');
    }
    const normalized = normalizeResult(result);
    if (normalized.resultType !== 'completed') throw bridgeError('COMPOSIO_CONNECTION_FAILED', 502, 'Composio connection setup did not complete successfully.');
    return normalized;
  }

  async function connections() {
    const session = await getSession();
    let result;
    try {
      result = await session.toolkits({ limit: 20 });
    } catch {
      throw bridgeError('COMPOSIO_CONNECTION_STATUS_FAILED', 502, 'Composio connection status could not be retrieved.');
    }
    return {
      toolkits: (result?.items || []).filter((item) => ALLOWED_TOOLKITS.includes(String(item.slug || '').toLowerCase())).map((item) => ({
        slug: item.slug,
        name: item.name,
        connected: item.connection?.isActive === true,
        accountStatus: item.connection?.connectedAccount?.status || null,
      })),
    };
  }

  return Object.freeze({ status, initialize, search, execute, connect, connections });
}

export { ALLOWED_TOOLKITS, FOUNDER_USER_ID };
