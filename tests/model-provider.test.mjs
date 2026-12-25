/**
 * RADARMatrix Model Provider Bridge Tests
 *
 * Validates the model-provider wiring for the agent adapters:
 *  - provider selection only from the authorized integration catalogue record;
 *  - unconfigured / unauthorized fallback to the deterministic PLANNED result;
 *  - structured output parsing and malformed output handling;
 *  - HTTP error and timeout fallback across providers;
 *  - no credential leaks into logs, audit or memory;
 *  - EXECUTE still requires explicit human authorization;
 *  - model output is stored as MODEL_GENERATED, never verified fact.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mp = require('../apps/mcp-server/src/runtime/model-provider.cjs');
const adapters = require('../apps/mcp-server/src/runtime/agent-adapters.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');
const catalogue = require('../apps/mcp-server/src/runtime/integration-catalogue.cjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return e.code === code; }
}

const FAKE_KEY = 'sk-test-PLANTED-SECRET-9f8e7d6c5b4a';
const okFetch = (content) => async () => ({
  ok: true, status: 200,
  text: async () => JSON.stringify({ model: 'test-model', choices: [{ message: { content } }], usage: { total_tokens: 12 } }),
});
const failFetch = (status) => async () => ({ ok: false, status, text: async () => '{"error":"nope"}' });

export async function runAllTests() {
  const cat = catalogue.loadCatalogue();
  const gatewayOnlyEnv = {
    RADARMATRIX_MODEL_GATEWAY_ENABLED: 'true',
    RADARMATRIX_MODEL_GATEWAY_MODE: 'staging',
    RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL: 'true',
    RADARMATRIX_MODEL_PROVIDER_ALLOWLIST: 'groq',
  };
  const env = { ...gatewayOnlyEnv, GROQ_API_KEY: FAKE_KEY };

  // --- Authorization from the catalogue record ---
  const auth = mp.providerAuthorization({ catalogueData: cat });
  check('M1: catalogue record authorizes the model provider', auth.authorized === true && auth.record.id === 'llm_openai_compatible_catalog');
  const denied = { ...cat, records: cat.records.map((r) => (r.id === 'llm_openai_compatible_catalog' ? { ...r, authorizationState: 'UNAUTHORIZED_UNVERIFIED' } : r)) };
  check('M2: unauthorized catalogue record blocks the provider', mp.providerAuthorization({ catalogueData: denied }).authorized === false);
  const noAdapter = { ...cat, records: cat.records.map((r) => (r.id === 'llm_openai_compatible_catalog' ? { ...r, adapterImplemented: false } : r)) };
  check('M3: unimplemented adapter blocks the provider', mp.providerAuthorization({ catalogueData: noAdapter }).reason === 'ADAPTER_NOT_IMPLEMENTED');

  // --- Provider selection ---
  const avail = mp.availableProviders({ env, catalogueData: cat });
  check('M4: configured provider is listed', avail.providers.some((p) => p.id === 'groq'));
  check('M5: unconfigured keyed provider is not listed', !avail.providers.some((p) => p.id === 'openrouter'));
  check('M6: availableProviders never returns key values', !JSON.stringify(avail).includes(FAKE_KEY));

  // --- Unconfigured fallback ---
  const none = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env: gatewayOnlyEnv, fetchImpl: okFetch('x'), catalogueData: cat, only: ['groq'] });
  check('M7: no configured provider returns invoked:false', none.invoked === false && none.reason === 'NO_PROVIDER_CONFIGURED');
  const unauth = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: okFetch('x'), catalogueData: denied });
  check('M8: unauthorized provider returns invoked:false', unauth.invoked === false && unauth.reason === 'NOT_AUTHORIZED');

  // --- Successful call ---
  const ok = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: okFetch('hello'), catalogueData: cat, preferredProviderId: 'groq' });
  check('M9: configured provider is invoked', ok.invoked === true && ok.providerId === 'groq' && ok.content === 'hello');
  check('M10: latency and usage are reported', typeof ok.latencyMs === 'number' && ok.usage.total_tokens === 12);

  // --- Structured output ---
  const structured = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: okFetch('```json\n{"answer":42}\n```'), structured: true, catalogueData: cat, preferredProviderId: 'groq' });
  check('M11: structured JSON output is parsed', structured.invoked === true && structured.structured.answer === 42);
  const malformed = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: okFetch('not json at all'), structured: true, catalogueData: cat, preferredProviderId: 'groq', only: ['groq'] });
  check('M12: malformed structured output is not accepted', malformed.invoked === false && malformed.attempts.some((a) => a.code === 'STRUCTURED_OUTPUT_INVALID'));

  // --- HTTP error and timeout fallback ---
  const httpFail = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: failFetch(500), catalogueData: cat, preferredProviderId: 'groq', only: ['groq'] });
  check('M13: HTTP error is reported as not invoked', httpFail.invoked === false && httpFail.reason === 'ALL_PROVIDERS_FAILED' && httpFail.attempts[0].code === 'PROVIDER_HTTP_ERROR');
  const slowFetch = () => new Promise(() => {});
  const timedOut = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: slowFetch, catalogueData: cat, preferredProviderId: 'groq', only: ['groq'], timeoutMs: 30 });
  check('M14: timeout is reported as not invoked', timedOut.invoked === false && timedOut.attempts.some((a) => a.code === 'TIMEOUT'));

  // --- No credential leak ---
  const leak = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: okFetch(`echo ${FAKE_KEY}`), catalogueData: cat, preferredProviderId: 'groq' });
  check('M15: key echoed by provider is scrubbed from content', leak.invoked === true && !leak.content.includes(FAKE_KEY) && leak.content.includes('[REDACTED]'));
  const errLeak = await mp.invoke({ messages: [{ role: 'user', content: 'hi' }], env, fetchImpl: async () => { throw new Error(`boom ${FAKE_KEY}`); }, catalogueData: cat, preferredProviderId: 'groq', only: ['groq'] });
  check('M16: key in error message is scrubbed', !JSON.stringify(errLeak).includes(FAKE_KEY));

  // --- Adapter integration ---
  const registry = eco.loadAgentRegistry();
  const reg = adapters.createAdapterRegistry({ registry, modelOptions: { only: ['groq'] } });
  const succ = reg.get('succubus_research_intelligence');
  const input = {};
  for (const field of succ.agent.input_schema.required || []) input[field] = 'Summarize research.';

  const planned = await succ.execute(input, { env: {}, fetchImpl: okFetch('x') });
  check('M17: adapter falls back to PLANNED when no provider is configured', planned.status === 'PLANNED' && planned.execution.modelInvoked === false && planned.model.invoked === false);

  const executed = await succ.execute(input, { env, fetchImpl: okFetch('model answer'), preferredProviderId: 'groq' });
  check('M18: adapter invokes the model when configured', executed.status === 'MODEL_RESPONSE' && executed.execution.modelInvoked === true && executed.output === 'model answer');
  check('M19: model output is stored as MODEL_GENERATED', executed.memoryProvenance === 'MODEL_GENERATED');
  const stored = reg.memoryStore.read('succubus_research_intelligence').records.find((r) => r.id === executed.memoryRecordId);
  check('M20: stored memory record is MODEL_GENERATED, not verified fact', stored && stored.provenance === 'MODEL_GENERATED');
  check('M21: model output is excluded from verified facts', !reg.memoryStore.getVerifiedFacts('succubus_research_intelligence').records.some((r) => r.id === executed.memoryRecordId));
  check('M22: model call is audited with a trace id', reg.auditLog.list().some((e) => e.type === 'agent.execute.model_invoked' && e.traceId === executed.traceId));
  check('M23: model call is recorded in execution history', reg.memoryStore.read('irus_security_intelligence').records.some((r) => r.scope === 'execution' && r.content.includes(executed.traceId)));
  check('M24: no credential appears in audit or memory', !JSON.stringify(reg.auditLog.list()).includes(FAKE_KEY) && !JSON.stringify(reg.memoryStore.read('succubus_research_intelligence')).includes(FAKE_KEY));

  // --- EXECUTE still requires human authorization ---
  const forge = reg.get('radarforge_engineering_orchestrator');
  check('M25: EXECUTE still requires explicit human authorization', throwsCode(() => forge.authorizeExecute('deploy_production', null), 'PERMISSION_DENIED'));

  // --- Admin status reports provider availability from catalogue state ---
  const admin = require('../apps/mcp-server/src/runtime/admin-status.cjs');
  const providerStatus = admin.modelProviderStatus({ catalogueData: cat, env });
  check('M26: admin provider status is not operational (connection UNKNOWN)', providerStatus.operational === false && providerStatus.connectionState === 'UNKNOWN');
  check('M27: admin provider status lists configured providers without keys', providerStatus.configuredProviders.some((p) => p.id === 'groq') && !JSON.stringify(providerStatus).includes(FAKE_KEY));

  console.log(`\nModel provider tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
