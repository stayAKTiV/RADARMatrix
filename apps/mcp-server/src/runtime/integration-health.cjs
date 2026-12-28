'use strict';

/**
 * RADARMatrix Integration Gateway — live health probes.
 *
 * The gateway tracks lifecycle state; this module performs the ACTUAL live
 * check that moves an integration to AVAILABLE. Rules:
 *
 *   1. A credential that is absent is reported as `credentialPresent: false`
 *      and the probe is NOT attempted. The result is UNAVAILABLE with the
 *      reason CREDENTIAL_MISSING — never a fabricated success.
 *   2. Credential VALUES are never returned, logged or included in a result.
 *      Only the env-var NAME and a boolean presence flag.
 *   3. A probe is a real HTTP request to the provider's documented endpoint
 *      with a short timeout. A non-2xx response is a failed check.
 *   4. Probes are read-only. No probe mutates provider state.
 */

const PROBES = Object.freeze({
  github_readonly: {
    credentialEnv: ['GITHUB_TOKEN', 'GH_TOKEN'],
    async probe({ token, fetchImpl, timeoutMs }) {
      const response = await fetchImpl('https://api.github.com/rate_limit', {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'radarmatrix-health-check',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, status: response.status, detail: response.ok ? 'GitHub API reachable' : `GitHub API returned HTTP ${response.status}` };
    },
  },
  cloudflare_workers_deploy: {
    credentialEnv: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    async probe({ token, accountId, fetchImpl, timeoutMs }) {
      if (!accountId) return { ok: false, status: null, detail: 'CLOUDFLARE_ACCOUNT_ID is not set' };
      const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, status: response.status, detail: response.ok ? 'Cloudflare Workers API reachable' : `Cloudflare API returned HTTP ${response.status}` };
    },
  },
  cloudflare_d1_durable_execution: {
    credentialEnv: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    async probe({ token, accountId, fetchImpl, timeoutMs }) {
      if (!accountId) return { ok: false, status: null, detail: 'CLOUDFLARE_ACCOUNT_ID is not set' };
      const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, status: response.status, detail: response.ok ? 'Cloudflare D1 API reachable' : `Cloudflare API returned HTTP ${response.status}` };
    },
  },
  supabase_workspace_store: {
    credentialEnv: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
    async probe({ token, baseUrl, fetchImpl, timeoutMs }) {
      if (!baseUrl) return { ok: false, status: null, detail: 'SUPABASE_URL is not set' };
      const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/rest/v1/`, {
        headers: { apikey: token, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, status: response.status, detail: response.ok ? 'Supabase REST reachable' : `Supabase returned HTTP ${response.status}` };
    },
  },
  llm_openai_compatible_catalog: {
    credentialEnv: ['GROQ_API_KEY', 'OPENROUTER_API_KEY', 'KILO_API_KEY', 'LLM7_API_KEY', 'OVH_API_KEY', 'NVIDIA_API_KEY', 'SILICONFLOW_API_KEY', 'MODELSCOPE_API_KEY', 'COHERE_API_KEY', 'GEMINI_API_KEY'],
    async probe({ token, fetchImpl, timeoutMs }) {
      // Keyless providers are always reachable; a keyed provider needs a key.
      const response = await fetchImpl('https://api.kilo.ai/api/gateway/models', {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, status: response.status, detail: response.ok ? 'Model gateway reachable' : `Model gateway returned HTTP ${response.status}` };
    },
  },
});

function envValue(env, names) {
  for (const name of names) {
    const value = env[name];
    if (typeof value === 'string' && value.trim()) return { name, value: value.trim() };
  }
  return null;
}

/**
 * Run a live health probe for one integration.
 *
 * @returns {Promise<{integrationId, credentialPresent, credentialEnv, available, detail, latencyMs, checkedAt}>}
 */
async function probeIntegration(integrationId, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 8000, now = () => new Date() } = {}) {
  const spec = PROBES[integrationId];
  const checkedAt = now().toISOString();
  if (!spec) {
    return {
      integrationId,
      credentialPresent: false,
      credentialEnv: [],
      available: false,
      detail: 'No live health probe is implemented for this integration',
      reason: 'NO_PROBE_IMPLEMENTED',
      latencyMs: 0,
      checkedAt,
    };
  }

  const found = envValue(env, spec.credentialEnv);
  const credentialPresent = Boolean(found);
  // github_readonly works unauthenticated (public rate limit endpoint), so it
  // is probed even without a token; every other probe needs its credential.
  const requiresCredential = integrationId !== 'github_readonly';
  if (requiresCredential && !credentialPresent) {
    return {
      integrationId,
      credentialPresent: false,
      credentialEnv: spec.credentialEnv,
      available: false,
      detail: `Credential not configured (${spec.credentialEnv.join(' or ')})`,
      reason: 'CREDENTIAL_MISSING',
      latencyMs: 0,
      checkedAt,
    };
  }

  const startedAt = Date.now();
  try {
    const result = await spec.probe({
      token: found ? found.value : null,
      accountId: env.CLOUDFLARE_ACCOUNT_ID || null,
      baseUrl: env.SUPABASE_URL || null,
      fetchImpl,
      timeoutMs,
    });
    return {
      integrationId,
      credentialPresent,
      credentialEnv: spec.credentialEnv,
      available: result.ok === true,
      detail: result.detail,
      reason: result.ok === true ? null : 'PROBE_FAILED',
      httpStatus: result.status ?? null,
      latencyMs: Date.now() - startedAt,
      checkedAt,
    };
  } catch (error) {
    return {
      integrationId,
      credentialPresent,
      credentialEnv: spec.credentialEnv,
      available: false,
      detail: `Probe failed: ${error.message}`,
      reason: error.name === 'TimeoutError' ? 'PROBE_TIMEOUT' : 'PROBE_ERROR',
      latencyMs: Date.now() - startedAt,
      checkedAt,
    };
  }
}

/** Probe every integration that has a probe implemented. */
async function probeAll({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 8000, now = () => new Date() } = {}) {
  const results = [];
  for (const id of Object.keys(PROBES)) {
    results.push(await probeIntegration(id, { env, fetchImpl, timeoutMs, now }));
  }
  return results;
}

module.exports = { PROBES, probeIntegration, probeAll };
