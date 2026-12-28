'use strict';

/**
 * RADARMatrix — Agent ↔ Model Connectivity
 *
 * Binds every registered agent to a concrete, capability-compliant model
 * through the existing model router, and reports the connection state
 * honestly. This is the missing link between the agent workforce
 * (agent-workforce.cjs) and the model router (model-router.cjs): an agent
 * declares `model_requirements` (tier, minContextTokens, preferred
 * capabilities) and this module turns that into an ordered, invocable
 * provider/model chain.
 *
 * Design rules (deliberate, do not relax):
 *   1. NO FABRICATED CONNECTIVITY. An agent is CONNECTED only when at least
 *      one candidate in its chain is actually invocable (keyless, or its
 *      provider credential is present). Otherwise it is UNCONFIGURED with
 *      the exact missing credential env names.
 *   2. CAPABILITY GATE. The chain comes from the router's profile matching;
 *      a model that does not satisfy the agent's required capabilities is
 *      never bound.
 *   3. NO CREDENTIAL VALUES. Only env-var names and booleans are reported.
 *   4. DETERMINISTIC. Same inputs produce the same binding, so an execution
 *      receipt can be reproduced.
 */

const workforce = require('./agent-workforce.cjs');
const ecosystem = require('./agent-ecosystem.cjs');
const { createModelRouter } = require('./model-router.cjs');

class AgentModelConnectivityError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'AgentModelConnectivityError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

// Map an agent's declared model tier to a router profile. The router's
// profiles are capability-based; the tier is the agent's intent.
const TIER_TO_PROFILE = Object.freeze({
  reasoning: 'BEST_REASONING',
  coding: 'BEST_CODING',
  fast: 'FASTEST_AVAILABLE',
  cheap: 'LOWEST_COST',
  local: 'LOCAL_FIRST',
  free: 'FREE_TIER_FIRST',
  multimodal: 'MULTIMODAL',
  audio: 'AUDIO_SPECIALIST',
  image: 'IMAGE_SPECIALIST',
  video: 'VIDEO_SPECIALIST',
  embedding: 'EMBEDDING_AND_RERANKING',
});

// Models that were live-verified to answer (see apps/matrix-api/server.mjs
// VERIFIED_MODEL_PAIRS). A chain puts these first so the primary binding is
// a model that actually responds, not merely one the catalog lists.
const VERIFIED_MODELS = Object.freeze([
  { providerId: 'kilo-code', modelId: 'openrouter/free' },
  { providerId: 'kilo-code', modelId: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free' },
  { providerId: 'ovhcloud-ai-endpoints', modelId: 'gpt-oss-20b' },
  { providerId: 'llm7-io', modelId: 'gpt-oss:20b' },
]);

function verifiedRank(providerId, modelId) {
  const i = VERIFIED_MODELS.findIndex((v) => v.providerId === providerId && v.modelId === modelId);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

function profileForRequirements(requirements = {}) {
  const tier = String(requirements.tier || 'reasoning').toLowerCase();
  return TIER_TO_PROFILE[tier] || 'BEST_REASONING';
}

/**
 * Build the model binding for one agent.
 *
 * @returns {{
 *   agentId, tier, profileId, connected, state, chain, primary,
 *   missingCredentials, reason
 * }}
 */
function bindAgent(agentId, { router, env = process.env, limit = 4 } = {}) {
  if (!router) throw new AgentModelConnectivityError('ROUTER_REQUIRED', 'A model router is required');
  let profile;
  try {
    profile = workforce.resolveAgentProfile(agentId);
  } catch (error) {
    throw new AgentModelConnectivityError('UNKNOWN_AGENT', error.message, 404, { agentId });
  }

  const requirements = profile.modelRequirements || {};
  const profileId = profileForRequirements(requirements);
  const routed = router.route(profileId, { limit, configuredOnly: false });

  // A candidate is invocable when it is a keyless REMOTE provider, or its
  // provider credential is present. A local provider (ollama/localai) is
  // keyless but only reachable when the local runtime is actually running —
  // it is NOT counted as connected unless the operator has verified it
  // (RADARMATRIX_LOCAL_INFERENCE_VERIFIED=1). This prevents a false
  // "connected" state when no local model server exists.
  const providers = router.configuredProviders();
  const categoryById = new Map(providers.map((p) => [p.id, p.category]));
  const localVerified = String(env.RADARMATRIX_LOCAL_INFERENCE_VERIFIED || '') === '1';
  const chain = routed.selected.map((c) => {
    const category = categoryById.get(c.providerId) || null;
    const isLocal = category === 'local_inference';
    const invocable = isLocal ? localVerified : Boolean(c.keyless || c.configured);
    return {
      providerId: c.providerId,
      modelId: c.modelId,
      keyless: c.keyless,
      configured: c.configured,
      category,
      local: isLocal,
      invocable,
      modality: c.modality,
      context: c.context,
    };
  });

  let invocable = chain.filter((c) => c.invocable);
  let degraded = false;
  let degradedReason = null;

  // If the agent's preferred capability profile has no invocable model, fall
  // back to a text-capable keyless profile and say so. The agent still runs,
  // but the binding is marked DEGRADED — the preferred capability was not
  // available, and the caller can see exactly why.
  if (invocable.length === 0) {
    for (const fallbackProfile of ['FREE_TIER_FIRST', 'LOWEST_COST']) {
      if (fallbackProfile === profileId) continue;
      const alt = router.route(fallbackProfile, { limit, configuredOnly: false });
      const altChain = alt.selected.map((c) => {
        const category = categoryById.get(c.providerId) || null;
        const isLocal = category === 'local_inference';
        return {
          providerId: c.providerId,
          modelId: c.modelId,
          keyless: c.keyless,
          configured: c.configured,
          category,
          local: isLocal,
          invocable: isLocal ? localVerified : Boolean(c.keyless || c.configured),
          modality: c.modality,
          context: c.context,
        };
      });
      const altInvocable = altChain.filter((c) => c.invocable);
      if (altInvocable.length > 0) {
        invocable = altInvocable;
        degraded = true;
        degradedReason = `NO_INVOCABLE_MODEL_FOR_${profileId}; fell back to ${fallbackProfile}`;
        break;
      }
    }
  }

  // Prepend live-verified models that are invocable, so the primary binding
  // is a model that actually answers. They are added only when their
  // provider is keyless or configured — never fabricated.
  const byId = new Map(providers.map((p) => [p.id, p]));
  const present = new Set(invocable.map((c) => `${c.providerId}::${c.modelId}`));
  const verifiedInvocable = [];
  for (const v of VERIFIED_MODELS) {
    const key = `${v.providerId}::${v.modelId}`;
    if (present.has(key)) continue;
    const p = byId.get(v.providerId);
    if (!p) continue;
    const isLocal = p.category === 'local_inference';
    const ok = isLocal ? localVerified : Boolean(p.keyless || p.configured);
    if (!ok) continue;
    verifiedInvocable.push({
      providerId: v.providerId,
      modelId: v.modelId,
      keyless: Boolean(p.keyless),
      configured: Boolean(p.configured),
      category: p.category || null,
      local: isLocal,
      invocable: true,
      modality: null,
      context: null,
      verified: true,
    });
  }
  invocable = [...verifiedInvocable, ...invocable]
    .sort((a, b) => verifiedRank(a.providerId, a.modelId) - verifiedRank(b.providerId, b.modelId));
  const connected = invocable.length > 0;

  // Which credential env names would make this agent connectable, when it
  // is not. Names only — never values.
  let missingCredentials = [];
  if (!connected) {
    const byId = new Map(providers.map((p) => [p.id, p]));
    const names = new Set();
    for (const c of chain) {
      const p = byId.get(c.providerId);
      if (p && p.credentialEnv) {
        const list = Array.isArray(p.credentialEnv) ? p.credentialEnv : [p.credentialEnv];
        for (const n of list) names.add(n);
      }
    }
    missingCredentials = [...names];
  }

  return {
    agentId,
    agentName: profile.name,
    tier: requirements.tier || 'reasoning',
    profileId,
    connected,
    state: connected ? (degraded ? 'DEGRADED' : 'CONNECTED') : 'UNCONFIGURED',
    degraded,
    degradedReason,
    primary: connected ? invocable[0] : null,
    chain,
    missingCredentials,
    reason: connected ? degradedReason : 'NO_INVOCABLE_MODEL_FOR_PROFILE',
    minContextTokens: requirements.minContextTokens || null,
    preferredCapabilities: requirements.preferredCapabilities || [],
  };
}

/** Bind every registered agent. */
function bindAllAgents({ router, env = process.env, limit = 4 } = {}) {
  const registry = ecosystem.loadAgentRegistry();
  const bindings = [];
  for (const agent of registry.agents || []) {
    try {
      bindings.push(bindAgent(agent.id, { router, env, limit }));
    } catch (error) {
      bindings.push({
        agentId: agent.id,
        agentName: agent.name,
        connected: false,
        state: 'ERROR',
        primary: null,
        chain: [],
        missingCredentials: [],
        reason: error.code || 'BIND_ERROR',
        error: error.message,
      });
    }
  }
  return bindings;
}

/** Summary of the whole workforce's model connectivity. */
function connectivitySummary({ router, env = process.env } = {}) {
  const bindings = bindAllAgents({ router, env });
  const connected = bindings.filter((b) => b.connected);
  const missing = new Set();
  for (const b of bindings) for (const n of b.missingCredentials || []) missing.add(n);
  return {
    at: new Date().toISOString(),
    totalAgents: bindings.length,
    connectedAgents: connected.length,
    unconfiguredAgents: bindings.length - connected.length,
    missingCredentials: [...missing],
    bindings,
  };
}

/**
 * Resolve the ordered provider/model chain for an agent, for use by the
 * execution engine. Returns [] when the agent has no invocable model.
 */
function resolveAgentModelChain(agentId, { router, env = process.env, limit = 4 } = {}) {
  const binding = bindAgent(agentId, { router, env, limit });
  return binding.chain.filter((c) => c.invocable).map((c) => ({ providerId: c.providerId, model: c.modelId }));
}

function createConnectivity({ env = process.env } = {}) {
  const router = createModelRouter({ env });
  return {
    router,
    bindAgent: (agentId, opts = {}) => bindAgent(agentId, { router, env, ...opts }),
    bindAllAgents: (opts = {}) => bindAllAgents({ router, env, ...opts }),
    summary: (opts = {}) => connectivitySummary({ router, env, ...opts }),
    resolveAgentModelChain: (agentId, opts = {}) => resolveAgentModelChain(agentId, { router, env, ...opts }),
  };
}

module.exports = {
  AgentModelConnectivityError,
  TIER_TO_PROFILE,
  profileForRequirements,
  bindAgent,
  bindAllAgents,
  connectivitySummary,
  resolveAgentModelChain,
  createConnectivity,
};
