import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const gateway = require('../apps/mcp-server/src/runtime/secure-model-gateway.cjs');
const modelProvider = require('../apps/mcp-server/src/runtime/model-provider.cjs');

const FAKE_KEY = 'sk-test-gateway-secret-1234567890';
const stagingEnv = {
  RADARMATRIX_MODEL_GATEWAY_ENABLED: 'true',
  RADARMATRIX_MODEL_GATEWAY_MODE: 'staging',
};
const localEnv = { ...stagingEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'ollama' };
const externalEnv = {
  ...stagingEnv,
  RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true',
  RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'groq',
  GROQ_API_KEY: FAKE_KEY,
};

function okFetch(content = 'ok', onRequest = null) {
  return async (url, init) => {
    if (onRequest) onRequest(url, init);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'test-model',
        choices: [{ message: { content } }],
        usage: { total_tokens: 4 },
      }),
    };
  };
}

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };
  const checkAsync = async (name, fn) => {
    try {
      await fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };

  check('G1: gateway is disabled by default', () => {
    assert.equal(gateway.resolveChain({ env: {} }).reason, 'GATEWAY_DISABLED');
  });

  check('G1b: an explicitly empty allowlist does not restore defaults', () => {
    const result = gateway.resolveChain({ env: { ...localEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: '' } });
    assert.deepEqual(result.policy.providers, []);
    assert.deepEqual(result.chain, []);
  });

  check('G2: production mode is rejected even when staging flags are set', () => {
    const result = gateway.resolveChain({ env: { ...localEnv, RADARMATRIX_RUNTIME_MODE: 'production' } });
    assert.equal(result.reason, 'PRODUCTION_DISABLED');
    assert.equal(result.chain.length, 0);
  });

  check('G3: staging mode is required', () => {
    const result = gateway.resolveChain({ env: { ...localEnv, RADARMATRIX_MODEL_GATEWAY_MODE: 'production' } });
    assert.equal(result.reason, 'GATEWAY_NOT_STAGING');
  });

  check('G4: unknown allowlist entries fail closed', () => {
    const result = gateway.resolveChain({ env: { ...localEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'not-a-provider' } });
    assert.equal(result.reason, 'UNKNOWN_ALLOWLIST_PROVIDER');
  });

  check('G5: local loopback providers are allowed only over HTTP loopback', () => {
    assert.equal(gateway.validateProviderUrl({ id: 'ollama', baseUrl: 'http://localhost:11434' }), null);
    assert.equal(gateway.validateProviderUrl({ id: 'ollama', baseUrl: 'http://192.0.2.10:11434' }), 'LOCAL_PROVIDER_NOT_LOOPBACK');
    assert.equal(gateway.validateProviderUrl({ id: 'ollama', baseUrl: 'https://localhost:11434' }), 'LOCAL_PROVIDER_NOT_LOOPBACK');
  });

  check('G6: external providers require HTTPS and reject loopback or URL credentials', () => {
    assert.equal(gateway.validateProviderUrl({ id: 'groq', baseUrl: 'http://api.groq.com/openai/v1' }), 'EXTERNAL_PROVIDER_NOT_HTTPS');
    assert.equal(gateway.validateProviderUrl({ id: 'groq', baseUrl: 'https://localhost:443' }), 'EXTERNAL_PROVIDER_LOOPBACK_DISALLOWED');
    assert.equal(gateway.validateProviderUrl({ id: 'groq', baseUrl: 'https://127.0.0.2:443' }), 'EXTERNAL_PROVIDER_LOOPBACK_DISALLOWED');
    assert.equal(gateway.validateProviderUrl({ id: 'groq', baseUrl: 'https://user:pass@api.groq.com/openai/v1' }), 'PROVIDER_URL_CREDENTIALS');
    assert.equal(gateway.validateProviderUrl({ id: 'ovhcloud-ai-endpoints', baseUrl: 'https://api.ovh.com/{account_id}/openai/v1' }), 'PROVIDER_URL_INVALID');
  });

  check('G6b: caller only restrictions are intersected with the policy allowlist', () => {
    const result = gateway.resolveChain({
      env: { ...localEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'ollama,localai' },
      only: ['ollama'],
    });
    assert.equal(result.reason, null);
    assert.deepEqual(result.chain.map((entry) => entry.providerId), ['ollama']);
  });

  await checkAsync('G7: an allowed local provider can invoke in staging', async () => {
    let requests = 0;
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: localEnv,
      only: ['ollama'],
      fetchImpl: okFetch('local', () => { requests += 1; }),
    });
    assert.equal(result.invoked, true);
    assert.equal(result.providerId, 'ollama');
    assert.equal(requests, 1);
  });

  await checkAsync('G8: external providers require explicit external approval', async () => {
    let requests = 0;
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: { ...externalEnv, RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'false' },
      preferredProviderId: 'groq',
      only: ['groq'],
      fetchImpl: okFetch('external', () => { requests += 1; }),
    });
    assert.equal(result.invoked, false);
    assert.equal(result.reason, 'EXTERNAL_PROVIDER_NOT_APPROVED');
    assert.equal(requests, 0);
  });

  await checkAsync('G9: a disallowed requested provider never silently falls back', async () => {
    let requests = 0;
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: { ...localEnv, GROQ_API_KEY: FAKE_KEY, RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true' },
      preferredProviderId: 'groq',
      only: ['groq'],
      fetchImpl: okFetch('external', () => { requests += 1; }),
    });
    assert.equal(result.invoked, false);
    assert.equal(result.reason, 'PROVIDER_NOT_ALLOWLISTED');
    assert.equal(requests, 0);
  });

  check('G10: unsupported external protocols are rejected', () => {
    const result = gateway.resolveChain({
      env: {
        ...stagingEnv,
        RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true',
        RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'anthropic',
        ANTHROPIC_API_KEY: FAKE_KEY,
      },
      only: ['anthropic'],
    });
    assert.equal(result.reason, 'PROVIDER_PROTOCOL_UNSUPPORTED');
  });

  check('G11: requested models must exactly match an allowed provider model', () => {
    const result = gateway.resolveChain({ env: externalEnv, only: ['groq'], model: 'not-a-catalog-model' });
    assert.equal(result.reason, 'MODEL_NOT_ALLOWLISTED');
    assert.equal(result.chain.length, 0);
  });

  check('G11b: non-chat catalog models are excluded', () => {
    const result = gateway.resolveChain({
      env: { ...localEnv, RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'localai' },
      only: ['localai'],
      model: 'stable-diffusion',
    });
    assert.equal(result.reason, 'MODEL_NOT_ALLOWLISTED');
    assert.equal(result.chain.length, 0);
  });

  await checkAsync('G12: timeout aborts the underlying fetch', async () => {
    let signal = null;
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: localEnv,
      only: ['ollama'],
      timeoutMs: 20,
      fetchImpl: async (url, init) => {
        signal = init.signal;
        return new Promise(() => {});
      },
    });
    assert.equal(result.invoked, false);
    assert.ok(result.attempts.some((attempt) => attempt.code === 'TIMEOUT'));
    assert.equal(signal.aborted, true);
  });

  await checkAsync('G13: gateway audit events contain metadata but no prompt, output, or credential', async () => {
    const events = [];
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'prompt-secret-value' }],
      env: externalEnv,
      preferredProviderId: 'groq',
      only: ['groq'],
      fetchImpl: okFetch(`output-secret-value ${FAKE_KEY}`),
      taskId: FAKE_KEY,
      onAudit: (event) => events.push(event),
    });
    assert.equal(result.invoked, true);
    assert.equal(events.length, 1);
    const serialized = JSON.stringify(events);
    assert.ok(!serialized.includes('prompt-secret-value'));
    assert.ok(!serialized.includes('output-secret-value'));
    assert.ok(!serialized.includes(FAKE_KEY));
    assert.equal(events[0].type, 'model.gateway.result');
    assert.equal(events[0].attempts[0].providerId, 'groq');
  });

  await checkAsync('G14: provider-returned metadata is scrubbed at the bridge boundary', async () => {
    const result = await modelProvider.invoke({
      messages: [{ role: 'user', content: 'hello' }],
      env: externalEnv,
      preferredProviderId: 'groq',
      only: ['groq'],
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          model: FAKE_KEY,
          choices: [{ message: { content: 'ok' } }],
          usage: { total_tokens: 2, note: FAKE_KEY },
        }),
      }),
    });
    assert.equal(result.invoked, true);
    assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
  });

  await checkAsync('G15: connection checks also fail closed before fetch', async () => {
    let requests = 0;
    const result = await modelProvider.checkConnection({
      env: {},
      fetchImpl: okFetch('unexpected', () => { requests += 1; }),
    });
    assert.equal(result.available, false);
    assert.equal(result.reason, 'GATEWAY_DISABLED');
    assert.equal(requests, 0);
  });

  console.log(`Secure model gateway tests: ${passed} passed, ${failed} failed`);
  return { failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
