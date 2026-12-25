/**
 * Capability-Aware Model Router Tests
 *
 * Covers: capability extraction from catalog modality strings, routing
 * profile definitions, capability-gated model selection, fallback chains,
 * configured-provider reporting, and summary accuracy. Verifies that a
 * routing profile never selects a model lacking the required capability
 * and that credential values are never exposed.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createModelRouter,
  modelCapabilities,
  satisfiesProfile,
  parseContext,
  ROUTING_PROFILES,
  CAPABILITIES,
  ModelRouterError,
} = require('../apps/mcp-server/src/runtime/model-router.cjs');

function makeRouter(overrides = {}) {
  return createModelRouter({ env: {}, ...overrides });
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try { fn(); passed += 1; }
    catch (error) { failed += 1; console.error(`  FAIL ${name}: ${error.message}`); }
  };

  // --- context parsing --------------------------------------------------------------------
  check('parseContext handles K suffix', () => {
    assert.equal(parseContext('128K'), 128000);
    assert.equal(parseContext('32K'), 32000);
  });

  check('parseContext handles plain numbers', () => {
    assert.equal(parseContext('4096'), 4096);
  });

  check('parseContext handles invalid input', () => {
    assert.equal(parseContext('unknown'), 0);
    assert.equal(parseContext(null), 0);
  });

  // --- capability extraction ----------------------------------------------------------------
  check('modelCapabilities detects reasoning', () => {
    const caps = modelCapabilities('Text (reasoning)');
    assert.ok(caps.has('reasoning'));
    assert.ok(caps.has('text'));
  });

  check('modelCapabilities detects coding', () => {
    const caps = modelCapabilities('Text (code)');
    assert.ok(caps.has('coding'));
    assert.ok(caps.has('text'));
  });

  check('modelCapabilities detects multimodal', () => {
    const caps = modelCapabilities('Text + Image + Audio + Video');
    assert.ok(caps.has('multimodal'));
    assert.ok(caps.has('vision'));
    assert.ok(caps.has('audio_input'));
    assert.ok(caps.has('video_input'));
  });

  check('modelCapabilities detects embeddings', () => {
    const caps = modelCapabilities('Embeddings');
    assert.ok(caps.has('embeddings'));
  });

  check('modelCapabilities detects reranking', () => {
    const caps = modelCapabilities('Reranking');
    assert.ok(caps.has('reranking'));
  });

  check('modelCapabilities detects image generation', () => {
    const caps = modelCapabilities('Image generation');
    assert.ok(caps.has('image_generation'));
  });

  check('modelCapabilities detects video generation', () => {
    const caps = modelCapabilities('Video generation');
    assert.ok(caps.has('video_generation'));
  });

  check('modelCapabilities detects speech synthesis', () => {
    const caps = modelCapabilities('Speech synthesis');
    assert.ok(caps.has('audio_output'));
  });

  check('modelCapabilities detects speech-to-text', () => {
    const caps = modelCapabilities('Speech-to-text');
    assert.ok(caps.has('audio_input'));
  });

  // --- profile satisfaction -------------------------------------------------------------------
  check('satisfiesProfile accepts matching capabilities', () => {
    const profile = ROUTING_PROFILES.BEST_REASONING;
    const model = { modality: 'Text (reasoning)', context: '128K' };
    const result = satisfiesProfile(model, profile);
    assert.equal(result.satisfied, true);
  });

  check('satisfiesProfile rejects missing capabilities', () => {
    const profile = ROUTING_PROFILES.BEST_REASONING;
    const model = { modality: 'Text', context: '128K' };
    const result = satisfiesProfile(model, profile);
    assert.equal(result.satisfied, false);
    assert.equal(result.missing, 'reasoning');
  });

  check('satisfiesProfile enforces context minimum', () => {
    const profile = { ...ROUTING_PROFILES.BEST_REASONING, maxContextMin: 100000 };
    const model = { modality: 'Text (reasoning)', context: '32K' };
    const result = satisfiesProfile(model, profile);
    assert.equal(result.satisfied, false);
  });

  check('satisfiesProfile enforces context maximum', () => {
    const profile = { ...ROUTING_PROFILES.FASTEST_AVAILABLE, maxContextMax: 64000 };
    const model = { modality: 'Text', context: '128K' };
    const result = satisfiesProfile(model, profile);
    assert.equal(result.satisfied, false);
  });

  check('satisfiesProfile handles anyOfCapabilities', () => {
    const profile = ROUTING_PROFILES.EMBEDDING_AND_RERANKING;
    const embeddingModel = { modality: 'Embeddings', context: '8K' };
    const rerankingModel = { modality: 'Reranking', context: '4K' };
    const textModel = { modality: 'Text', context: '128K' };
    assert.equal(satisfiesProfile(embeddingModel, profile).satisfied, true);
    assert.equal(satisfiesProfile(rerankingModel, profile).satisfied, true);
    assert.equal(satisfiesProfile(textModel, profile).satisfied, false);
  });

  // --- router: profiles -------------------------------------------------------------------------
  check('listProfiles returns all defined profiles', () => {
    const router = makeRouter();
    const profiles = router.listProfiles();
    assert.equal(profiles.length, Object.keys(ROUTING_PROFILES).length);
    const ids = profiles.map((p) => p.id);
    assert.ok(ids.includes('BEST_REASONING'));
    assert.ok(ids.includes('BEST_CODING'));
    assert.ok(ids.includes('LOWEST_COST'));
    assert.ok(ids.includes('MULTIMODAL'));
  });

  check('getProfile returns profile details', () => {
    const router = makeRouter();
    const profile = router.getProfile('BEST_REASONING');
    assert.equal(profile.id, 'BEST_REASONING');
    assert.ok(profile.description);
    assert.ok(profile.requiredCapabilities.includes('reasoning'));
  });

  check('getProfile throws for unknown profile', () => {
    const router = makeRouter();
    assert.throws(
      () => router.getProfile('NONEXISTENT'),
      (e) => e instanceof ModelRouterError && e.code === 'UNKNOWN_PROFILE',
    );
  });

  // --- router: model listing ----------------------------------------------------------------------
  check('listModels returns models from the catalog', () => {
    const router = makeRouter();
    const models = router.listModels();
    assert.ok(models.length > 0);
    // Every model should have capabilities extracted.
    for (const m of models.slice(0, 10)) {
      assert.ok(Array.isArray(m.capabilities));
      assert.ok(m.providerId);
      assert.ok(m.modelId);
    }
  });

  check('listModels filters by capability', () => {
    const router = makeRouter();
    const reasoningModels = router.listModels({ capability: 'reasoning' });
    assert.ok(reasoningModels.length > 0);
    for (const m of reasoningModels) {
      assert.ok(m.capabilities.includes('reasoning'));
    }
  });

  check('listModels filters by profile', () => {
    const router = makeRouter();
    const reasoningModels = router.listModels({ profileId: 'BEST_REASONING' });
    for (const m of reasoningModels) {
      assert.ok(m.capabilities.includes('reasoning'), `Model ${m.modelId} should have reasoning capability`);
    }
  });

  check('listModels never exposes credential values', () => {
    const router = makeRouter();
    const models = router.listModels();
    for (const m of models) {
      const str = JSON.stringify(m);
      // Check for actual credential patterns, not field names like contextTokens.
      assert.ok(!str.includes('sk-'), 'Model listing must not contain API keys');
      assert.ok(!str.includes('Bearer '), 'Model listing must not contain Bearer tokens');
      assert.ok(!str.includes('api_key'), 'Model listing must not contain api_key values');
      assert.ok(!str.includes('password'), 'Model listing must not contain passwords');
      // credentialEnv is a field NAME (e.g. OPENAI_API_KEY), which is safe to expose.
      // The value must never appear.
    }
  });

  // --- router: routing ------------------------------------------------------------------------------
  check('route returns ordered candidates for BEST_REASONING', () => {
    const router = makeRouter();
    const result = router.route('BEST_REASONING');
    assert.equal(result.profile.id, 'BEST_REASONING');
    assert.ok(Array.isArray(result.selected));
    // Every selected model must have the reasoning capability.
    for (const s of result.selected) {
      assert.ok(s.capabilities.includes('reasoning'), `Selected model ${s.modelId} lacks reasoning`);
    }
  });

  check('route returns fallback chain', () => {
    const router = makeRouter();
    const result = router.route('BEST_CODING');
    assert.ok(Array.isArray(result.fallbackChain));
    for (const fc of result.fallbackChain) {
      assert.ok(fc.providerId);
      assert.ok(fc.model);
    }
  });

  check('route includes verification honesty note', () => {
    const router = makeRouter();
    const result = router.route('LOWEST_COST');
    assert.ok(result.verification.note.includes('not live-verified'));
  });

  check('route respects limit', () => {
    const router = makeRouter();
    const result = router.route('BEST_REASONING', { limit: 2 });
    assert.ok(result.selected.length <= 2);
  });

  check('route excludes specified providers', () => {
    const router = makeRouter();
    const all = router.route('BEST_REASONING', { limit: 50 });
    const excludedProvider = all.selected[0]?.providerId;
    if (excludedProvider) {
      const filtered = router.route('BEST_REASONING', { limit: 50, exclude: [excludedProvider] });
      for (const s of filtered.selected) {
        assert.notEqual(s.providerId, excludedProvider);
      }
    }
  });

  // --- router: LOWEST_COST prefers keyless --------------------------------------------------------------
  check('LOWEST_COST profile prefers keyless providers', () => {
    const router = makeRouter();
    const result = router.route('LOWEST_COST', { configuredOnly: false, limit: 10 });
    if (result.selected.length > 1) {
      // Keyless providers should rank first.
      const firstKeyless = result.selected.findIndex((s) => s.keyless);
      const firstNonKeyless = result.selected.findIndex((s) => !s.keyless);
      if (firstKeyless !== -1 && firstNonKeyless !== -1) {
        assert.ok(firstKeyless < firstNonKeyless, 'Keyless providers should rank before non-keyless in LOWEST_COST');
      }
    }
  });

  // --- router: fallback chain ------------------------------------------------------------------------------
  check('fallbackChain returns capability-compliant alternatives', () => {
    const router = makeRouter();
    const chain = router.fallbackChain('reasoning');
    for (const c of chain) {
      const caps = modelCapabilities(c.modality);
      assert.ok(caps.has('reasoning'), `Fallback model ${c.model} lacks reasoning capability`);
    }
  });

  check('fallbackChain excludes specified providers', () => {
    const router = makeRouter();
    const all = router.fallbackChain('text', { limit: 10 });
    if (all.length > 0) {
      const excluded = all[0].providerId;
      const filtered = router.fallbackChain('text', { limit: 10, exclude: [excluded] });
      for (const c of filtered) {
        assert.notEqual(c.providerId, excluded);
      }
    }
  });

  // --- router: configured providers ---------------------------------------------------------------------------
  check('configuredProviders reports names only, never values', () => {
    const router = makeRouter();
    const providers = router.configuredProviders();
    assert.ok(providers.length > 0);
    for (const p of providers) {
      assert.ok(p.id);
      assert.ok('keyless' in p);
      assert.ok('configured' in p);
      // credentialEnv is a NAME, not a value.
      if (p.credentialEnv) {
        assert.match(p.credentialEnv, /^[A-Z0-9_]+$/);
      }
    }
  });

  // --- router: summary --------------------------------------------------------------------------------------
  check('summary reports accurate catalog statistics', () => {
    const router = makeRouter();
    const summary = router.summary();
    assert.equal(summary.totalProviders, 36);
    assert.ok(summary.totalModels > 0);
    assert.equal(summary.profileCount, Object.keys(ROUTING_PROFILES).length);
    assert.ok(summary.keylessProviders >= 0);
  });

  check('summary lists available capabilities', () => {
    const router = makeRouter();
    const summary = router.summary();
    assert.ok(Array.isArray(summary.capabilities));
    assert.ok(summary.capabilities.includes('text'));
    assert.ok(summary.capabilities.includes('reasoning'));
  });

  return { passed, failed };
}
