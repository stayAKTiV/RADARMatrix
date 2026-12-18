'use strict';

/**
 * RADARMatrix Capability-Aware Model Router
 *
 * Extends the existing 36-provider catalog (packages/llm-catalog/catalog.json)
 * with capability-aware routing profiles. A routing profile must never select
 * a model that lacks the required capability — the router reads each model's
 * modality from the catalog and matches it against the profile's requirements.
 *
 * Routing profiles:
 *   BEST_REASONING, BEST_CODING, LOWEST_COST, LOCAL_FIRST, FREE_TIER_FIRST,
 *   FASTEST_AVAILABLE, MULTIMODAL, AUDIO_SPECIALIST, IMAGE_SPECIALIST,
 *   VIDEO_SPECIALIST, EMBEDDING_AND_RERANKING
 *
 * Design rules (deliberate, do not relax):
 *   1. CAPABILITY GATE. A model is never selected if its modality does not
 *      satisfy the profile's required capabilities. The catalog's modality
 *      string is the source of truth.
 *   2. HONESTY. The catalog's modality, context and rateLimit fields are
 *      metadata compiled from public documentation — not live-verified.
 *      The router reports verification status truthfully.
 *   3. CREDENTIALS. The router never reads or returns credential values.
 *      It reports which providers are configured (env var set) by name only.
 *   4. FALLBACK. If the preferred model/provider fails, the router produces
 *      an ordered fallback chain of capability-compliant candidates.
 *   5. NO ASSUMPTIONS. A model without a verified capability profile is
 *      excluded from profiles that require that capability.
 */

const llm = require('./llm-providers.cjs');

class ModelRouterError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ModelRouterError';
    this.code = code;
    this.status = status;
  }
}

// Normalized capability vocabulary derived from catalog modality strings.
const CAPABILITIES = Object.freeze({
  text: ['text', 'text (code)', 'text (reasoning)', 'text + vision', 'text + image', 'multimodal', 'text + image + audio + video', 'text + image + video'],
  reasoning: ['text (reasoning)'],
  coding: ['text (code)'],
  vision: ['text + vision', 'text + image', 'multimodal', 'text + image + audio + video', 'text + image + video'],
  audio_input: ['text + image + audio + video', 'speech-to-text'],
  audio_output: ['speech synthesis'],
  video_input: ['text + image + audio + video', 'text + image + video'],
  video_generation: ['video generation'],
  image_generation: ['image generation', 'image enhancement'],
  embeddings: ['embedding', 'embeddings', 'embedding (multimodal)'],
  reranking: ['reranking'],
  multimodal: ['multimodal', 'text + image + audio + video', 'text + image + video', 'text + image', 'text + vision'],
});

// Routing profile definitions. Each profile lists required capabilities and
// selection preferences.
const ROUTING_PROFILES = Object.freeze({
  BEST_REASONING: {
    description: 'Highest-capability reasoning models',
    requiredCapabilities: ['reasoning', 'text'],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
  },
  BEST_CODING: {
    description: 'Models optimized for code generation',
    requiredCapabilities: ['coding', 'text'],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
  },
  LOWEST_COST: {
    description: 'Keyless and free-tier models first',
    requiredCapabilities: ['text'],
    preferKeyless: true,
    preferLowCost: true,
    maxContextMin: 0,
  },
  LOCAL_FIRST: {
    description: 'Local/keyless inference providers first',
    requiredCapabilities: ['text'],
    preferKeyless: true,
    preferLowCost: true,
    maxContextMin: 0,
    onlyCategories: ['local'],
  },
  FREE_TIER_FIRST: {
    description: 'Keyless providers before paid',
    requiredCapabilities: ['text'],
    preferKeyless: true,
    preferLowCost: true,
    maxContextMin: 0,
  },
  FASTEST_AVAILABLE: {
    description: 'Small, fast models first',
    requiredCapabilities: ['text'],
    preferKeyless: false,
    preferLowCost: true,
    maxContextMin: 0,
    maxContextMax: 64000,
  },
  MULTIMODAL: {
    description: 'Models accepting multiple input modalities',
    requiredCapabilities: ['multimodal'],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
  },
  AUDIO_SPECIALIST: {
    description: 'Speech-to-text and speech synthesis models',
    requiredCapabilities: ['audio_input'],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
    anyOfCapabilities: [['audio_input'], ['audio_output']],
  },
  IMAGE_SPECIALIST: {
    description: 'Image generation and vision models',
    requiredCapabilities: [],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
    anyOfCapabilities: [['image_generation'], ['vision']],
  },
  VIDEO_SPECIALIST: {
    description: 'Video generation models',
    requiredCapabilities: ['video_generation'],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
  },
  EMBEDDING_AND_RERANKING: {
    description: 'Embedding and reranking models',
    requiredCapabilities: [],
    preferKeyless: false,
    preferLowCost: false,
    maxContextMin: 0,
    anyOfCapabilities: [['embeddings'], ['reranking']],
  },
});

/** Parse a context string like "128K" or "32K" into a number. */
function parseContext(context) {
  if (typeof context !== 'string') return 0;
  const match = context.match(/(\d+)\s*([KM]?)/i);
  if (!match) return 0;
  const num = parseInt(match[1], 10);
  const unit = (match[2] || '').toUpperCase();
  if (unit === 'K') return num * 1000;
  if (unit === 'M') return num * 1000000;
  return num;
}

/** Determine which normalized capabilities a model's modality satisfies. */
function modelCapabilities(modality) {
  const mod = String(modality || '').toLowerCase().trim();
  const caps = new Set();
  for (const [cap, patterns] of Object.entries(CAPABILITIES)) {
    if (patterns.some((p) => mod === p || mod.includes(p))) caps.add(cap);
  }
  // 'text' is satisfied by any text-based modality.
  if (mod.includes('text') || mod.includes('multimodal')) caps.add('text');
  return caps;
}

/** Check if a model satisfies a profile's capability requirements. */
function satisfiesProfile(model, profile) {
  const caps = modelCapabilities(model.modality);
  const required = profile.requiredCapabilities || [];
  for (const req of required) {
    if (!caps.has(req)) return { satisfied: false, missing: req };
  }
  if (profile.anyOfCapabilities) {
    const anyGroup = profile.anyOfCapabilities;
    const groupOk = anyGroup.some((group) => group.every((c) => caps.has(c)) || group.some((c) => caps.has(c)));
    if (!groupOk) return { satisfied: false, missing: `anyOf:${JSON.stringify(anyGroup)}` };
  }
  const ctx = parseContext(model.context);
  if (profile.maxContextMin && ctx < profile.maxContextMin) {
    return { satisfied: false, missing: `context>=${profile.maxContextMin}` };
  }
  if (profile.maxContextMax && ctx > profile.maxContextMax) {
    return { satisfied: false, missing: `context<=${profile.maxContextMax}` };
  }
  return { satisfied: true, missing: null, capabilities: [...caps] };
}

/**
 * Create the capability-aware model router.
 *
 * @param {object} deps
 * @param {object} [deps.env]  environment override for tests (names only)
 * @param {Function} [deps.now] clock override for tests
 */
function createModelRouter({ env = process.env, now = () => new Date() } = {}) {
  const catalog = llm.loadCatalog();

  function listProfiles() {
    return Object.entries(ROUTING_PROFILES).map(([id, p]) => ({
      id,
      description: p.description,
      requiredCapabilities: p.requiredCapabilities,
      anyOfCapabilities: p.anyOfCapabilities || null,
      preferKeyless: p.preferKeyless,
      preferLowCost: p.preferLowCost,
    }));
  }

  function getProfile(id) {
    const profile = ROUTING_PROFILES[id];
    if (!profile) throw new ModelRouterError('UNKNOWN_PROFILE', `Unknown routing profile: ${id}`, 404);
    return { id, ...profile };
  }

  /**
   * List all models in the catalog with their normalized capabilities and
   * configured status. Never returns credential values.
   */
  function listModels({ profileId = null, capability = null, configuredOnly = false } = {}) {
    const results = [];
    for (const provider of catalog.providers) {
      let configured = false;
      try { configured = llm.isConfigured(provider.id, env); } catch { configured = false; }
      if (configuredOnly && !configured) continue;
      for (const model of provider.models || []) {
        const caps = modelCapabilities(model.modality);
        if (capability && !caps.has(capability)) continue;
        let profileMatch = null;
        if (profileId) {
          const profile = ROUTING_PROFILES[profileId];
          if (!profile) throw new ModelRouterError('UNKNOWN_PROFILE', `Unknown routing profile: ${profileId}`, 404);
          profileMatch = satisfiesProfile(model, profile);
          if (!profileMatch.satisfied) continue;
        }
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          providerCategory: provider.category,
          keyless: Boolean(provider.keyless),
          configured,
          modelId: model.id,
          modality: model.modality,
          context: model.context,
          contextTokens: parseContext(model.context),
          maxOutput: model.maxOutput,
          rateLimit: model.rateLimit,
          capabilities: [...caps],
          profileMatch,
        });
      }
    }
    return results;
  }

  /**
   * Route: select the best model(s) for a routing profile.
   * Returns an ordered candidate list with the top choice first.
   */
  function route(profileId, { limit = 5, configuredOnly = true, exclude = [] } = {}) {
    const profile = getProfile(profileId);
    const excludeSet = new Set(exclude);
    let candidates = listModels({ profileId, configuredOnly });
    candidates = candidates.filter((c) => !excludeSet.has(c.providerId) && !excludeSet.has(c.modelId));

    // Sort by profile preferences.
    candidates.sort((a, b) => {
      // 1. Keyless preference
      if (profile.preferKeyless && a.keyless !== b.keyless) return a.keyless ? -1 : 1;
      // 2. Configured preference
      if (a.configured !== b.configured) return a.configured ? -1 : 1;
      // 3. Category preference (e.g. local first)
      if (profile.onlyCategories) {
        const aIn = profile.onlyCategories.includes(a.providerCategory);
        const bIn = profile.onlyCategories.includes(b.providerCategory);
        if (aIn !== bIn) return aIn ? -1 : 1;
      }
      // 4. Larger context first (when no maxContextMax constraint)
      if (!profile.maxContextMax && a.contextTokens !== b.contextTokens) return b.contextTokens - a.contextTokens;
      // 5. Smaller context first (fastest available)
      if (profile.maxContextMax && a.contextTokens !== b.contextTokens) return a.contextTokens - b.contextTokens;
      return a.providerId.localeCompare(b.providerId);
    });

    const selected = candidates.slice(0, limit);
    return {
      profile: { id: profile.id, description: profile.description },
      routedAt: now().toISOString(),
      totalCandidates: candidates.length,
      selected: selected.map((c, i) => ({
        rank: i + 1,
        providerId: c.providerId,
        providerName: c.providerName,
        modelId: c.modelId,
        modality: c.modality,
        context: c.context,
        keyless: c.keyless,
        configured: c.configured,
        capabilities: c.capabilities,
      })),
      fallbackChain: selected.map((c) => ({ providerId: c.providerId, model: c.modelId })),
      verification: {
        note: 'Catalog metadata compiled from public documentation; not live-verified. Connection state must be confirmed by a live check before invocation.',
        configuredProviderCount: candidates.filter((c) => c.configured || c.keyless).length,
      },
    };
  }

  /**
   * Build a fallback chain for a specific required capability.
   * Used when a preferred provider fails during invocation.
   */
  function fallbackChain(capability, { exclude = [], limit = 3 } = {}) {
    const excludeSet = new Set(exclude);
    const candidates = listModels({ capability, configuredOnly: true })
      .filter((c) => !excludeSet.has(c.providerId) && !excludeSet.has(c.modelId));
    candidates.sort((a, b) => {
      if (a.keyless !== b.keyless) return a.keyless ? -1 : 1;
      return b.contextTokens - a.contextTokens;
    });
    return candidates.slice(0, limit).map((c) => ({
      providerId: c.providerId,
      model: c.modelId,
      modality: c.modality,
      keyless: c.keyless,
    }));
  }

  /** Report which providers are configured (env var set or keyless). Names only. */
  function configuredProviders() {
    const result = [];
    for (const provider of catalog.providers) {
      let configured = false;
      try { configured = llm.isConfigured(provider.id, env); } catch { configured = false; }
      result.push({
        id: provider.id,
        name: provider.name,
        category: provider.category,
        keyless: Boolean(provider.keyless),
        configured,
        credentialEnv: provider.credentialEnv || null,
        modelCount: (provider.models || []).length,
      });
    }
    return result;
  }

  function summary() {
    const totalModels = catalog.providers.reduce((sum, p) => sum + (p.models || []).length, 0);
    const configured = configuredProviders().filter((p) => p.configured || p.keyless);
    return {
      at: now().toISOString(),
      totalProviders: catalog.providers.length,
      totalModels,
      configuredProviders: configured.length,
      keylessProviders: catalog.providers.filter((p) => p.keyless).length,
      profileCount: Object.keys(ROUTING_PROFILES).length,
      capabilities: Object.keys(CAPABILITIES),
    };
  }

  return {
    listProfiles,
    getProfile,
    listModels,
    route,
    fallbackChain,
    configuredProviders,
    summary,
    modelCapabilities,
    satisfiesProfile,
    parseContext,
    ROUTING_PROFILES,
    CAPABILITIES,
  };
}

module.exports = {
  ModelRouterError,
  CAPABILITIES,
  ROUTING_PROFILES,
  parseContext,
  modelCapabilities,
  satisfiesProfile,
  createModelRouter,
};
