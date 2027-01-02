'use strict';

const llm = require('./llm-providers.cjs');
const { createModelRouter } = require('./model-router.cjs');

class ProviderRegistryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ProviderRegistryError';
    this.code = code;
    this.status = status;
  }
}

function createProviderCapabilityRegistry({ env = process.env, router = null, invoke = null, now = () => new Date() } = {}) {
  const modelRouter = router || createModelRouter({ env });
  const catalog = llm.loadCatalog();
  const health = new Map();

  function providerRecord(provider) {
    let configured = false;
    try { configured = llm.isConfigured(provider.id, env); } catch { configured = false; }
    const keyless = Boolean(provider.keyless);
    const current = health.get(provider.id) || {};
    return {
      id: provider.id,
      name: provider.name,
      category: provider.category,
      keyless,
      credentialEnv: provider.credentialEnv || null,
      modelCount: (provider.models || []).length,
      states: {
        discovered: 'DISCOVERED',
        configured: configured || keyless ? 'CONFIGURED' : 'NOT_CONFIGURED',
        authenticated: keyless ? 'NOT_REQUIRED' : configured ? 'CONFIGURED_UNVERIFIED' : 'UNAUTHENTICATED',
        reachable: current.reachable || 'UNKNOWN',
        modelAvailable: current.modelAvailable || 'UNKNOWN',
        invocationSuccessful: current.invocationSuccessful || 'NOT_ATTEMPTED',
        rateLimited: current.rateLimited || 'UNKNOWN',
        degraded: current.degraded || 'UNKNOWN',
        unavailable: !configured && !keyless ? 'UNAVAILABLE' : current.unavailable || 'UNKNOWN',
      },
      lastCheckedAt: current.lastCheckedAt || null,
      lastError: current.lastError || null,
    };
  }

  function list() {
    return catalog.providers.map(providerRecord);
  }

  function get(providerId) {
    const provider = catalog.providers.find((candidate) => candidate.id === providerId);
    if (!provider) throw new ProviderRegistryError('PROVIDER_NOT_FOUND', `Unknown provider: ${providerId}`, 404);
    return providerRecord(provider);
  }

  function recordInvocation(providerId, modelId, result = {}) {
    const provider = catalog.providers.find((candidate) => candidate.id === providerId);
    if (!provider) throw new ProviderRegistryError('PROVIDER_NOT_FOUND', `Unknown provider: ${providerId}`, 404);
    const invoked = result.invoked === true;
    const rateLimited = String(result.reason || result.code || '').includes('RATE') || result.status === 429;
    const current = health.get(providerId) || {};
    health.set(providerId, {
      reachable: invoked ? 'REACHABLE' : result.reason ? 'UNREACHABLE' : 'UNKNOWN',
      modelAvailable: invoked ? 'AVAILABLE' : result.modelNotFound ? 'UNAVAILABLE' : 'UNKNOWN',
      invocationSuccessful: invoked ? 'SUCCESS' : 'FAILED',
      rateLimited: rateLimited ? 'RATE_LIMITED' : 'NOT_RATE_LIMITED',
      degraded: result.fellBack === true ? 'DEGRADED' : 'NOT_DEGRADED',
      unavailable: invoked ? 'AVAILABLE' : 'UNAVAILABLE',
      lastCheckedAt: now().toISOString(),
      lastError: invoked ? null : String(result.reason || result.code || 'INVOCATION_FAILED'),
      lastModelId: modelId || null,
    });
    return get(providerId);
  }

  async function check(providerId, modelId = null) {
    const provider = get(providerId);
    if (!invoke) return { providerId, available: false, status: 'UNKNOWN', reason: 'LIVE_CHECK_NOT_CONFIGURED', states: provider.states };
    const model = modelId || (catalog.providers.find((candidate) => candidate.id === providerId)?.models?.[0]?.id || null);
    if (!model) return { providerId, available: false, status: 'UNAVAILABLE', reason: 'NO_MODEL_AVAILABLE', states: provider.states };
    try {
      const result = await invoke({ providerId, model });
      const record = recordInvocation(providerId, model, result);
      return {
        providerId,
        modelId: model,
        available: result.invoked === true,
        status: result.invoked === true ? 'AVAILABLE' : 'UNAVAILABLE',
        reason: result.invoked === true ? null : result.reason || 'INVOCATION_FAILED',
        states: record.states,
      };
    } catch (error) {
      const record = recordInvocation(providerId, model, { invoked: false, reason: error.code || 'INVOCATION_FAILED' });
      return { providerId, modelId: model, available: false, status: 'UNAVAILABLE', reason: error.code || 'INVOCATION_FAILED', states: record.states };
    }
  }

  function summary() {
    const providers = list();
    return {
      at: now().toISOString(),
      totalProviders: providers.length,
      configuredProviders: providers.filter((provider) => provider.states.configured === 'CONFIGURED').length,
      reachableProviders: providers.filter((provider) => provider.states.reachable === 'REACHABLE').length,
      availableInvocations: providers.filter((provider) => provider.states.invocationSuccessful === 'SUCCESS').length,
      rateLimitedProviders: providers.filter((provider) => provider.states.rateLimited === 'RATE_LIMITED').length,
      degradedProviders: providers.filter((provider) => provider.states.degraded === 'DEGRADED').length,
      unavailableProviders: providers.filter((provider) => provider.states.unavailable === 'UNAVAILABLE').length,
      note: 'Catalogue and configuration states are not proof of live provider health.',
    };
  }

  return {
    list,
    get,
    check,
    recordInvocation,
    summary,
    route: modelRouter.route.bind(modelRouter),
    fallbackChain: modelRouter.fallbackChain.bind(modelRouter),
    listModels: modelRouter.listModels.bind(modelRouter),
    configuredProviders: modelRouter.configuredProviders.bind(modelRouter),
  };
}

module.exports = {
  ProviderRegistryError,
  createProviderCapabilityRegistry,
};
