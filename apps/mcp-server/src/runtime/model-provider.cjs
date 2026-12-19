'use strict';

/**
 * RADARMatrix Model Provider Bridge (Phase 4 — model routing for agent adapters)
 *
 * Connects the agent runtime adapters to a real model provider through the
 * EXISTING integration catalogue record `llm_openai_compatible_catalog` and the
 * existing LLM provider client (llm-providers.cjs). It adds no new provider,
 * endpoint, model or credential source.
 *
 * Rules (deliberate, do not relax):
 *   1. Only providers present in packages/llm-catalog/catalog.json are usable.
 *      The catalogue record must be adapterImplemented and AUTHORIZED_VERIFIED;
 *      otherwise the bridge reports NO_PROVIDER and the adapter falls back to
 *      its deterministic PLANNED result.
 *   2. Credentials are read from process.env at call time only. A key is never
 *      stored, logged, returned, written to audit or written to memory. Every
 *      string that leaves this module is scrubbed of the resolved key.
 *   3. Connection state is never assumed. The catalogue record's connectionState
 *      is UNKNOWN; a call is attempted and its outcome recorded. A failed call
 *      is reported as a failure, never as a model invocation.
 *   4. Structured output: the caller may request a JSON object. Malformed
 *      output is reported as STRUCTURED_OUTPUT_INVALID and is not silently
 *      repaired or treated as verified fact.
 *   5. Fallback: providers are tried only after the secure staging gateway
 *      allows the provider and exact requested model. If every candidate fails,
 *      the bridge returns { invoked: false, ... }.
 */

const llm = require('./llm-providers.cjs');
const catalogue = require('./integration-catalogue.cjs');
const { createModelReceiptLog } = require('./model-receipts.cjs');
const secureGateway = require('./secure-model-gateway.cjs');

const CATALOGUE_RECORD_ID = 'llm_openai_compatible_catalog';
const DEFAULT_TIMEOUT_MS = 20000;

class ModelProviderError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ModelProviderError';
    this.code = code;
    this.status = status;
  }
}

/** Replace any occurrence of a secret value in a string. */
function scrub(value, secrets) {
  if (typeof value !== 'string') return value;
  let out = value;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

function scrubDeep(value, secrets) {
  if (typeof value === 'string') return scrub(value, secrets);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, secrets));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, secrets);
    return out;
  }
  return value;
}

function recordInvocationResult({ receiptLog, auditLog, onAudit, result, taskId, agentId, secrets = [] }) {
  const safe = (value) => typeof value === 'string' ? scrub(value, secrets) : value;
  const attempts = (result.attempts || []).map((attempt) => ({
    providerId: safe(attempt.providerId) || null,
    model: safe(attempt.model) || null,
    ok: attempt.ok === true,
    code: safe(attempt.code) || null,
    status: attempt.status ?? null,
    latencyMs: typeof attempt.latencyMs === 'number' ? attempt.latencyMs : null,
  }));
  if (receiptLog) {
    receiptLog.record({
      providerId: safe(result.providerId) || null,
      model: safe(result.model) || null,
      invoked: result.invoked === true,
      reason: safe(result.reason) || null,
      latencyMs: result.latencyMs,
      usage: result.usage,
      attempts,
      fellBack: result.fellBack,
      taskId: safe(taskId) || null,
      agentId: safe(agentId) || null,
    });
  }
  const auditRecord = {
    type: 'model.gateway.result',
    invoked: result.invoked === true,
    reason: safe(result.reason) || null,
    providerId: safe(result.providerId) || null,
    model: safe(result.model) || null,
    latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : null,
    attempts,
    taskId: safe(taskId) || null,
    agentId: safe(agentId) || null,
  };
  if (auditLog && typeof auditLog.record === 'function') auditLog.record(auditRecord);
  else if (typeof onAudit === 'function') onAudit(auditRecord);
}

/**
 * Determine whether the model-provider integration is authorized for use.
 * Reads the catalogue record only; never assumes a connection state.
 */
function providerAuthorization({ catalogueData = null } = {}) {
  const cat = catalogueData || catalogue.loadCatalogue();
  const record = (cat.records || []).find((r) => r.id === CATALOGUE_RECORD_ID);
  if (!record) return { authorized: false, reason: 'CATALOGUE_RECORD_MISSING', record: null };
  if (!record.adapterImplemented) return { authorized: false, reason: 'ADAPTER_NOT_IMPLEMENTED', record };
  if (record.authorizationState !== 'AUTHORIZED_VERIFIED') return { authorized: false, reason: 'NOT_AUTHORIZED', record };
  return { authorized: true, reason: null, record };
}

/**
 * List providers that are usable right now: present in the catalog, and either
 * keyless or with their credential env var set. Never returns key values.
 */
function availableProviders({ env = process.env, catalogueData = null } = {}) {
  const auth = providerAuthorization({ catalogueData });
  if (!auth.authorized) return { authorized: false, reason: auth.reason, providers: [] };
  const providers = [];
  for (const p of llm.listProviders()) {
    let configured = false;
    try { configured = llm.isConfigured(p.id, env); } catch { configured = false; }
    if (!configured) continue;
    providers.push({ id: p.id, name: p.name, keyless: p.keyless, credentialEnv: p.credentialEnv, modelCount: p.modelCount });
  }
  return { authorized: true, reason: null, providers };
}

/** Collect the secret values currently resolvable, for scrubbing. */
function collectSecrets(env) {
  const secrets = [];
  for (const p of llm.listProviders()) {
    if (p.keyless || !p.credentialEnv) continue;
    const v = env[p.credentialEnv];
    if (v && String(v).trim()) secrets.push(String(v).trim());
  }
  return secrets;
}

function parseStructured(content) {
  if (typeof content !== 'string') return { ok: false, error: 'EMPTY_CONTENT' };
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : trimmed;
  try {
    const value = JSON.parse(candidate);
    if (value === null || typeof value !== 'object') return { ok: false, error: 'NOT_AN_OBJECT' };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: 'INVALID_JSON' };
  }
}

/**
 * Explicit provider lifecycle (directive: model execution).
 *
 *   DISCOVERED -> REGISTERED -> CONFIGURED -> CONNECTED -> VERIFIED -> AVAILABLE
 *   plus FAILED / SUSPENDED.
 *
 * A provider is never reported AVAILABLE merely because it exists in the
 * catalog. CONFIGURED requires its credential env var to be set (or keyless);
 * CONNECTED/VERIFIED/AVAILABLE require a real successful invocation recorded
 * in the receipt log. A failed invocation moves it to FAILED.
 */
const PROVIDER_LIFECYCLE = Object.freeze([
  'DISCOVERED', 'REGISTERED', 'CONFIGURED', 'CONNECTED', 'VERIFIED', 'AVAILABLE', 'FAILED', 'SUSPENDED',
]);

function providerLifecycle({ env = process.env, catalogueData = null, receipts = null } = {}) {
  const cat = catalogueData || catalogue.loadCatalogue();
  const auth = providerAuthorization({ catalogueData: cat });
  const out = [];
  for (const p of llm.listProviders()) {
    let configured = false;
    try { configured = llm.isConfigured(p.id, env); } catch { configured = false; }
    let state = 'REGISTERED';
    if (configured) state = 'CONFIGURED';
    if (receipts && Array.isArray(receipts)) {
      const mine = receipts.filter((r) => r.providerId === p.id);
      if (mine.length > 0) {
        const last = mine[mine.length - 1];
        if (last.invoked === true) state = 'AVAILABLE';
        else if (state === 'CONFIGURED') state = 'FAILED';
      }
    }
    out.push({
      id: p.id,
      name: p.name,
      keyless: p.keyless,
      credentialEnv: p.credentialEnv,
      configured,
      authorized: auth.authorized,
      lifecycle: state,
    });
  }
  return { authorized: auth.authorized, reason: auth.reason, providers: out };
}

/**
 * Invoke a model through the authorized catalogue integration.
 *
 * @param {object} opts
 * @param {Array}  opts.messages
 * @param {string} [opts.preferredProviderId]
 * @param {string} [opts.model]
 * @param {boolean} [opts.structured]  request a JSON object response
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.timeoutMs]
 * @param {object} [opts.env]
 * @param {Function} [opts.fetchImpl]
 * @param {object} [opts.catalogueData]
 * @returns {Promise<object>} always resolves; `invoked` is true only on a real successful call
 */
async function invoke(opts = {}) {
  const {
    messages,
    preferredProviderId = null,
    model = null,
    structured = false,
    maxTokens = 512,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    env = process.env,
    fetchImpl = globalThis.fetch,
    catalogueData = null,
    only = null,
    exclude = [],
    receiptLog = null,
    auditLog = null,
    onAudit = null,
    taskId = null,
    agentId = null,
  } = opts;

  const startedAt = Date.now();
  const secrets = collectSecrets(env);
  const auth = providerAuthorization({ catalogueData });
  if (!auth.authorized) {
    const result = { invoked: false, reason: auth.reason, attempts: [], latencyMs: 0, providerId: null, model: null, content: null, structured: null, usage: null };
    recordInvocationResult({ receiptLog, auditLog, onAudit, result, taskId, agentId, secrets });
    return scrubDeep(result, secrets);
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new ModelProviderError('BAD_REQUEST', 'messages must be a non-empty array');
  }
  if (typeof fetchImpl !== 'function') {
    const result = { invoked: false, reason: 'NO_FETCH', attempts: [], latencyMs: 0, providerId: null, model: null, content: null, structured: null, usage: null };
    recordInvocationResult({ receiptLog, auditLog, onAudit, result, taskId, agentId, secrets });
    return scrubDeep(result, secrets);
  }

  const gateway = secureGateway.resolveChain({ preferredProviderId, model, env, only, exclude });
  if (gateway.reason) {
    const result = { invoked: false, reason: gateway.reason, attempts: [], latencyMs: Date.now() - startedAt, providerId: gateway.providerId || null, model, content: null, structured: null, usage: null };
    recordInvocationResult({ receiptLog, auditLog, onAudit, result, taskId, agentId, secrets });
    return scrubDeep(result, secrets);
  }
  const chain = gateway.chain;
  if (chain.length === 0) {
    const result = { invoked: false, reason: 'NO_PROVIDER_CONFIGURED', attempts: [], latencyMs: Date.now() - startedAt, providerId: null, model: null, content: null, structured: null, usage: null };
    recordInvocationResult({ receiptLog, auditLog, onAudit, result, taskId, agentId, secrets });
    return scrubDeep(result, secrets);
  }

  const attempts = [];
  for (const entry of chain) {
    const attemptStart = Date.now();
    try {
      const result = await secureGateway.chatWithTimeout({
        providerId: entry.providerId,
        model: entry.model,
        messages,
        maxTokens,
        env,
        fetchImpl,
        timeoutMs,
      });
      const latencyMs = Date.now() - attemptStart;
      const content = scrub(result.content, secrets);
      let structuredValue = null;
      if (structured) {
        const parsed = parseStructured(content);
        if (!parsed.ok) {
          attempts.push({ providerId: entry.providerId, model: entry.model, ok: false, code: 'STRUCTURED_OUTPUT_INVALID', detail: parsed.error, latencyMs });
          continue;
        }
        structuredValue = scrubDeep(parsed.value, secrets);
      }
      attempts.push({ providerId: entry.providerId, model: entry.model, ok: true, latencyMs });
      const success = {
        invoked: true,
        reason: null,
        providerId: entry.providerId,
        model: result.model || entry.model,
        content,
        structured: structuredValue,
        usage: result.usage || null,
        keyless: Boolean(result.keyless),
        latencyMs: Date.now() - startedAt,
        attempts,
        fellBack: attempts.length > 1,
      };
      recordInvocationResult({ receiptLog, auditLog, onAudit, result: success, taskId, agentId, secrets });
      return scrubDeep(success, secrets);
    } catch (error) {
      attempts.push({
        providerId: entry.providerId,
        model: entry.model,
        ok: false,
        code: error?.code || 'UNKNOWN',
        status: error?.status ?? null,
        message: scrub(error?.message || String(error), secrets),
        latencyMs: Date.now() - attemptStart,
      });
    }
  }

  const failed = {
    invoked: false,
    reason: 'ALL_PROVIDERS_FAILED',
    attempts,
    latencyMs: Date.now() - startedAt,
    providerId: null,
    model: null,
    content: null,
    structured: null,
    usage: null,
  };
  recordInvocationResult({ receiptLog, auditLog, onAudit, result: failed, taskId, agentId, secrets });
  return scrubDeep(failed, secrets);
}

/**
 * Live connection check for the model-provider integration.
 *
 * Performs a real, minimal request against the first configured provider in
 * the existing fallback chain and reports the honest outcome:
 *
 *   NOT_AUTHORIZED   catalogue record is not AUTHORIZED_VERIFIED / adapter missing
 *   NOT_CONFIGURED   no provider in the catalog has its credential env var set
 *   AVAILABLE        the provider answered a real request
 *   UNREACHABLE      the request failed at the network/transport level
 *   ERROR            the provider answered with an error status or invalid body
 *
 * The result never contains a credential value: every string is scrubbed.
 * A check that did not run is never reported as AVAILABLE.
 */
async function checkConnection({ env = process.env, fetchImpl = globalThis.fetch, catalogueData = null, timeoutMs = 10000, preferredProviderId = null } = {}) {
  const checkedAt = new Date().toISOString();
  const auth = providerAuthorization({ catalogueData });
  if (!auth.authorized) {
    return { available: false, state: 'UNAVAILABLE', reason: auth.reason, providerId: null, model: null, latencyMs: 0, checkedAt, detail: null };
  }
  const available = availableProviders({ env, catalogueData });
  if (available.providers.length === 0) {
    return { available: false, state: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', providerId: null, model: null, latencyMs: 0, checkedAt, detail: null };
  }
  const gateway = secureGateway.resolveChain({ preferredProviderId, env });
  if (gateway.reason) {
    return { available: false, state: 'UNAVAILABLE', reason: gateway.reason, providerId: gateway.providerId || null, model: null, latencyMs: 0, checkedAt, detail: null };
  }
  if (typeof fetchImpl !== 'function') {
    return { available: false, state: 'UNAVAILABLE', reason: 'NO_FETCH', providerId: null, model: null, latencyMs: 0, checkedAt, detail: null };
  }
  const secrets = collectSecrets(env);
  const chain = gateway.chain;
  if (chain.length === 0) {
    return { available: false, state: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', providerId: null, model: null, latencyMs: 0, checkedAt, detail: null };
  }
  const entry = chain[0];
  const startedAt = Date.now();
  try {
    const result = await secureGateway.chatWithTimeout({
      providerId: entry.providerId,
      model: entry.model,
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 1,
      env,
      fetchImpl,
      timeoutMs,
    });
    return {
      available: true,
      state: 'AVAILABLE',
      reason: null,
      providerId: entry.providerId,
      model: result.model || entry.model,
      latencyMs: Date.now() - startedAt,
      checkedAt,
      detail: null,
    };
  } catch (error) {
    const code = error?.code || 'UNKNOWN';
    const transport = ['TIMEOUT', 'NETWORK_ERROR', 'FETCH_FAILED', 'ECONNREFUSED', 'ENOTFOUND'].includes(code) || error?.status == null;
    return {
      available: false,
      state: 'UNAVAILABLE',
      reason: transport ? 'UNREACHABLE' : 'ERROR',
      providerId: entry.providerId,
      model: entry.model,
      latencyMs: Date.now() - startedAt,
      checkedAt,
      detail: scrub(error?.message || String(error), secrets),
    };
  }
}

module.exports = {
  ModelProviderError,
  CATALOGUE_RECORD_ID,
  PROVIDER_LIFECYCLE,
  providerAuthorization,
  availableProviders,
  providerLifecycle,
  parseStructured,
  invoke,
  checkConnection,
  scrub,
  createModelReceiptLog,
};
