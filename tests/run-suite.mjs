#!/usr/bin/env node
/**
 * Generic single-suite runner for CI and focused workflows.
 *
 * Usage: node tests/run-suite.mjs <suite-name> [<suite-name>...]
 * where each name maps to a registered tests/<name>.test.mjs suite exporting
 * runAllTests. The registry uses literal import specifiers (the authority
 * boundary forbids non-literal dynamic imports). Exit code is non-zero when
 * any suite reports failures.
 */
const SUITES = {
  'webhook-verification': () => import('./webhook-verification.test.mjs'),
  'webhook-gateway': () => import('./webhook-gateway.test.mjs'),
  'composio-webhook': () => import('./composio-webhook.test.mjs'),
  'webhook-d1': () => import('./webhook-d1.test.mjs'),
  'agent-operations': () => import('./agent-operations.test.mjs'),
  'event-acceptance': () => import('./event-acceptance.test.mjs'),
  'worker-bundle': () => import('./worker-bundle.test.mjs'),
};

const names = process.argv.slice(2);
if (names.length === 0) {
  console.error('Usage: node tests/run-suite.mjs <suite-name> [<suite-name>...]');
  process.exit(2);
}

let failed = 0;
for (const name of names) {
  try {
    const load = SUITES[name];
    if (!load) {
      console.error(`Unknown suite: ${name} (registered: ${Object.keys(SUITES).join(', ')})`);
      process.exit(2);
    }
    const mod = await load();
    const result = await mod.runAllTests();
    const suiteFailed = typeof result === 'number' ? result : (result && typeof result.failed === 'number' ? result.failed : 0);
    failed += suiteFailed;
    if (suiteFailed > 0) {
      console.error(`Suite ${name}: ${suiteFailed} failure(s)`);
      console.error(`::error title=Suite ${name} failed::${suiteFailed} test(s) failed; see console output above`);
    }
  } catch (error) {
    console.error(`Suite ${name}: crashed: ${error && error.stack ? error.stack : error}`);
    console.error(`::error title=Suite ${name} crashed::${String(error && error.message ? error.message : error).slice(0, 1200)}`);
    failed += 1;
  }
}
process.exit(failed > 0 ? 1 : 0);
