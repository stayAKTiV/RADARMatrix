'use strict';

const llm = require('./llm-providers.cjs');

const DEFAULT_PROVIDER_ALLOWLIST = Object.freeze(['ollama', 'localai']);
const LOCAL_PROVIDER_IDS = new Set(['ollama', 'localai']);
const OPENAI_COMPATIBLE_PROVIDER_IDS = new Set([
  'cerebras',
  'deepinfra',
  'deepseek',
  'fireworks',
  'groq',
  'llm7-io',
  'mistral',
  'modelscope',
  'novita',
  'nvidia-nim',
  'ollama',
  'openai',
  'openrouter',
  'ovhcloud-ai-endpoints',
  'siliconflow',
  'together',
  'xai',
]);
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function parseProviderList(value) {
  if (Array.isArray(value)) {
    const providers = value.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim());
    return [...new Set(providers)];
  }
  if (typeof value !== 'string') return null;
  if (!value.trim()) return [];
  const providers = value.split(',').map((id) => id.trim()).filter(Boolean);
  return [...new Set(providers)];
}

function getGatewayPolicy(env = {}) {
  return {
    enabled: env.RADARMATRIX_MODEL_GATEWAY_ENABLED === 'true',
    mode: env.RADARMATRIX_MODEL_GATEWAY_MODE || '',
    runtimeMode: env.RADARMATRIX_RUNTIME_MODE || '',
    allowExternal: env.RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL === 'true',
    providers: parseProviderList(env.RADARMATRIX_MODEL_PROVIDER_ALLOWLIST) || [...DEFAULT_PROVIDER_ALLOWLIST],
  };
}

function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase();
  return LOOPBACK_HOSTNAMES.has(normalized)
    || normalized.startsWith('127.')
    || normalized === '::ffff:127.0.0.1'
    || normalized === '[::ffff:127.0.0.1]';
}

function isChatModel(model) {
  const modality = String(model?.modality || '').toLowerCase();
  return modality.startsWith('text') || modality === 'multimodal';
}

function validateProviderUrl(provider) {
  if (typeof provider.baseUrl !== 'string' || /[{}]/.test(provider.baseUrl)) return 'PROVIDER_URL_INVALID';
  let url;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    return 'PROVIDER_URL_INVALID';
  }
  if (url.username || url.password) return 'PROVIDER_URL_CREDENTIALS';
  const local = LOCAL_PROVIDER_IDS.has(provider.id);
  if (local) {
    if (url.protocol !== 'http:' || !isLoopbackHostname(url.hostname)) return 'LOCAL_PROVIDER_NOT_LOOPBACK';
    return null;
  }
  if (url.protocol !== 'https:') return 'EXTERNAL_PROVIDER_NOT_HTTPS';
  if (isLoopbackHostname(url.hostname)) return 'EXTERNAL_PROVIDER_LOOPBACK_DISALLOWED';
  return null;
}

function resolveChain({ preferredProviderId = null, model = null, env = {}, only = null, exclude = [] } = {}) {
  const policy = getGatewayPolicy(env);
  if (!policy.enabled) return { policy, chain: [], reason: 'GATEWAY_DISABLED' };
  if (policy.runtimeMode === 'production') return { policy, chain: [], reason: 'PRODUCTION_DISABLED' };
  if (policy.mode !== 'staging') return { policy, chain: [], reason: 'GATEWAY_NOT_STAGING' };

  const allowedProviders = new Set(policy.providers);
  for (const providerId of allowedProviders) {
    try {
      llm.getProvider(providerId);
    } catch {
      return { policy, chain: [], reason: 'UNKNOWN_ALLOWLIST_PROVIDER', providerId };
    }
  }

  const requestedOnly = only == null ? null : Array.isArray(only) ? only : [only];
  if (requestedOnly) {
    const disallowed = requestedOnly.find((providerId) => !allowedProviders.has(providerId));
    if (disallowed) return { policy, chain: [], reason: 'PROVIDER_NOT_ALLOWLISTED', providerId: disallowed };
  }
  if (preferredProviderId && !allowedProviders.has(preferredProviderId)) {
    return { policy, chain: [], reason: 'PROVIDER_NOT_ALLOWLISTED', providerId: preferredProviderId };
  }

  const chainOnly = requestedOnly || policy.providers;
  const chain = llm.buildFallbackChain({ preferredProviderId, model, env, only: chainOnly, exclude });
  const allowedChain = [];
  for (const entry of chain) {
    const provider = llm.getProvider(entry.providerId);
    const local = LOCAL_PROVIDER_IDS.has(provider.id);
    if (!local && !policy.allowExternal) {
      return { policy, chain: [], reason: 'EXTERNAL_PROVIDER_NOT_APPROVED', providerId: provider.id };
    }
    if (!local && !OPENAI_COMPATIBLE_PROVIDER_IDS.has(provider.id)) {
      return { policy, chain: [], reason: 'PROVIDER_PROTOCOL_UNSUPPORTED', providerId: provider.id };
    }
    const urlReason = validateProviderUrl(provider);
    if (urlReason) return { policy, chain: [], reason: urlReason, providerId: provider.id };
    const catalogModel = (provider.models || []).find((candidate) => candidate.id === entry.model);
    if (!catalogModel || !isChatModel(catalogModel)) continue;
    if (model && entry.model !== model) continue;
    allowedChain.push(entry);
  }

  if (chain.length > 0 && allowedChain.length === 0) {
    return { policy, chain: [], reason: model ? 'MODEL_NOT_ALLOWLISTED' : 'NO_CHAT_MODEL' };
  }
  return { policy, chain: allowedChain, reason: null };
}

async function chatWithTimeout({ timeoutMs = 20000, fetchImpl = globalThis.fetch, ...chatOptions } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new llm.LLMProviderError('NO_FETCH', 'A fetch implementation is required');
  }
  const controller = new AbortController();
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new llm.LLMProviderError('TIMEOUT', `Model request timed out after ${timeoutMs}ms`, {
        providerId: chatOptions.providerId || null,
      }));
    }, timeoutMs);
  });
  const guardedFetch = (url, init = {}) => fetchImpl(url, { ...init, signal: controller.signal });
  try {
    return await Promise.race([
      llm.chat({ ...chatOptions, fetchImpl: guardedFetch }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  DEFAULT_PROVIDER_ALLOWLIST,
  LOCAL_PROVIDER_IDS,
  OPENAI_COMPATIBLE_PROVIDER_IDS,
  getGatewayPolicy,
  isLoopbackHostname,
  isChatModel,
  validateProviderUrl,
  resolveChain,
  chatWithTimeout,
};
