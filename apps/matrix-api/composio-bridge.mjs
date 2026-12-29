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
      transport: 'native_sdk',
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
      sessionMode: 'native_sdk',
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

  async function connect(toolkit) {
    if (typeof toolkit !== 'string' || !ALLOWED_TOOLKITS.includes(toolkit.toLowerCase())) {
      throw bridgeError('INVALID_COMPOSIO_TOOLKIT', 400, 'toolkit must be GitHub, Gmail or Cloudflare.');
    }
    const normalizedToolkit = toolkit.toLowerCase();
    const session = await getSession();
    let connectionRequest;
    try {
      connectionRequest = await session.authorize(normalizedToolkit);
    } catch {
      throw bridgeError('COMPOSIO_CONNECTION_FAILED', 502, 'Composio could not create an authorization link. Check the toolkit auth configuration.');
    }
    const redirectUrl = connectionRequest?.redirectUrl || connectionRequest?.redirect_url || null;
    if (typeof redirectUrl !== 'string' || !/^https:\/\//i.test(redirectUrl)) {
      throw bridgeError('COMPOSIO_CONNECTION_LINK_MISSING', 502, 'Composio did not return a valid authorization link.');
    }
    return { toolkit: normalizedToolkit, redirectUrl };
  }

  async function connections() {
    const session = await getSession();
    let result;
    try {
      result = await session.toolkits({ toolkits: [...ALLOWED_TOOLKITS], limit: 20 });
    } catch {
      throw bridgeError('COMPOSIO_CONNECTION_STATUS_FAILED', 502, 'Composio connection status could not be retrieved.');
    }
    return {
      toolkits: (result?.items || []).filter((item) => ALLOWED_TOOLKITS.includes(String(item.slug || '').toLowerCase())).map((item) => ({
        slug: String(item.slug).toLowerCase(),
        name: item.name,
        connected: item.connection?.isActive === true,
        accountStatus: item.connection?.connectedAccount?.status || null,
      })),
    };
  }

  return Object.freeze({ status, initialize, search, execute, connect, connections });
}

export { ALLOWED_TOOLKITS, FOUNDER_USER_ID };
