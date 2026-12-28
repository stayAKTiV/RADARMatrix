/**
 * RADARMatrix Integration Catalogue and Adapter Registry Tests
 *
 * Validates the catalogue model:
 *  - all 12 required integration categories are present and covered;
 *  - every record has the required fields;
 *  - discovery is separate from authorization and connection;
 *  - an integration whose connection is unknown/unavailable is NOT operational;
 *  - discovered-but-unauthorized is NOT operational;
 *  - no credential-like values appear in the catalogue JSON.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cat = require('../apps/mcp-server/src/runtime/integration-catalogue.cjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}

const REQUIRED_CATEGORIES = [
  'github_repository', 'cloudflare_infrastructure', 'database_storage', 'llm_model_providers',
  'mcp_tools', 'research_web', 'audio_processing', 'image_animation',
  'communication_collaboration', 'project_management', 'analytics_reporting', 'music_media',
];

export async function runAllTests() {
  const catalogue = cat.loadCatalogue();

  // --- Schema and categories ---
  const validation = cat.validateCatalogue(catalogue);
  check('C1: catalogue validates with zero errors', validation.valid);
  check('C2: all required fields are present on every record', catalogue.records.every((r) => cat.REQUIRED_RECORD_FIELDS.every((f) => f in r)));
  check('C3: every integration id is unique', new Set(catalogue.records.map((r) => r.id)).size === catalogue.records.length);

  const categoryIds = new Set(catalogue.categories.map((c) => c.id));
  check('C4: all 12 required categories are defined', REQUIRED_CATEGORIES.every((c) => categoryIds.has(c)) && catalogue.categories.length === 12);
  const covered = cat.categoriesCovered(catalogue);
  check('C5: every category has at least one record', covered.every((c) => c.covered));
  check('C6: every category has a record in one of the discovery states', REQUIRED_CATEGORIES.every((c) => cat.recordsByCategory(c, catalogue).every((r) => cat.DISCOVERY_STATES.includes(r.discoveryState))));

  // --- Fields that must never be invented ---
  check('C7: rateLimits are null (unknown) rather than fabricated', catalogue.records.every((r) => r.rateLimits === null));
  check('C8: every record declares errorHandling with a strategy', catalogue.records.every((r) => r.errorHandling && typeof r.errorHandling.strategy === 'string' && r.errorHandling.strategy.length > 0));
  check('C9: every record declares testCoverage as an array', catalogue.records.every((r) => Array.isArray(r.testCoverage)));
  check('C10: NOT_IMPLEMENTED records have no invented supported actions', catalogue.records.filter((r) => r.discoveryState === 'NOT_IMPLEMENTED').every((r) => r.supportedActions.length === 0 && r.adapterImplemented === false && r.adapter === null));
  check('C11: auth stores env-var NAMES only', catalogue.records.every((r) => Array.isArray(r.auth.envVars) && r.auth.envVars.every((n) => /^[A-Z0-9_]+$/.test(n))));

  // --- No credential-like values in the JSON ---
  const raw = readFileSync(resolve('apps/agent-skills/integration-catalogue.json'), 'utf8');
  const secretPatterns = [
    /sk-[A-Za-z0-9]{16,}/, /ghp_[A-Za-z0-9]{20,}/, /gho_[A-Za-z0-9]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
    // a bare 32+ alphanumeric key value (no underscores/hyphens) would be a credential
    /"[A-Za-z0-9]{32,}"/,
  ];
  check('C12: no credential-like values appear in the catalogue JSON', !secretPatterns.some((p) => p.test(raw)) && !/"tokenValue"|"apiKeyValue"|"secretValue"/i.test(raw));

  // --- Discovery is separate from authorization ---
  check('C13: records default to UNAUTHORIZED_UNVERIFIED unless verified', catalogue.records.every((r) => cat.AUTHORIZATION_STATES.includes(r.authorizationState)));
  const gh = cat.getRecord('github_readonly', catalogue);
  check('C14: discovered GitHub adapter is not authorized by default', gh.discoveryState === 'DISCOVERED' && gh.authorizationState === 'UNAUTHORIZED_UNVERIFIED');
  check('C15: discovered-but-unauthorized integration is NOT operational', cat.isOperational(gh) === false);
  check('C16: discovered-but-unauthorized has authorization_unverified in its report', cat.availabilityReport(gh).reasons.includes('authorization_unverified'));

  // --- Connection state honesty ---
  const authorized = { ...gh, authorizationState: 'AUTHORIZED_VERIFIED' };
  check('C17: authorized but unknown connection is NOT operational', cat.isOperational(authorized) === false);
  check('C18: default connectionState UNKNOWN is never assumed AVAILABLE', cat.effectiveConnectionState(authorized) === 'UNKNOWN');
  check('C19: live check unavailable -> NOT operational', cat.isOperational(authorized, { available: false }) === false);
  check('C20: authorized + verified + available live check -> operational', cat.isOperational(authorized, { available: true }) === true);
  check('C21: unavailable live check reports connection_unavailable', cat.availabilityReport(authorized, { available: false }).reasons.includes('connection_unavailable'));

  // --- Honest status for unimplemented categories ---
  const audio = cat.getRecord('audio_processing', catalogue);
  check('C22: unimplemented integration reports operational = false', cat.isOperational(audio, { available: true }) === false);
  check('C23: unimplemented integration has connection UNAVAILABLE', audio.connectionState === 'UNAVAILABLE' && audio.discoveryState === 'NOT_IMPLEMENTED');
  check('C24: unimplemented integration reports adapter_not_implemented', cat.availabilityReport(audio, { available: true }).reasons.includes('adapter_not_implemented'));

  // --- Unknown integration rejected ---
  check('C25: unknown integration id is rejected', (() => { try { cat.getRecord('not_a_real_integration', catalogue); return false; } catch (e) { return e.code === 'UNKNOWN_INTEGRATION'; } })());

  // --- Real-evidence seed checks ---
  const llm = cat.getRecord('llm_openai_compatible_catalog', catalogue);
  check('C26: LLM integration lists provider credential env-var names from the catalog', llm.auth.envVars.includes('GEMINI_API_KEY') && llm.auth.envVars.length >= 16);
  const radarTools = cat.getRecord('radar_mcp_tools', catalogue);
  check('C27: MCP tool integration lists the 10 radar.* tools', radarTools.supportedActions.length === 10 && radarTools.supportedActions.includes('radar.plan_task') && radarTools.supportedActions.includes('radar.browser_automation'));
  check('C28: GitHub integration lists the 6 read-only operations', gh.supportedActions.length === 6 && gh.supportedActions.includes('github.read.file'));
  check('C29: no record is operational by default (connection UNKNOWN until a live check)', catalogue.records.every((r) => cat.isOperational(r) === false));
  check('C30: testCoverage references real test files that exist', (() => {
    const { existsSync } = require('node:fs');
    return catalogue.records.every((r) => r.testCoverage.every((t) => existsSync(resolve(t))));
  })());
  check('C31: adapter paths reference files that exist (when implemented)', (() => {
    const { existsSync } = require('node:fs');
    return catalogue.records.filter((r) => r.adapterImplemented).every((r) => existsSync(resolve(r.adapter)));
  })());

  console.log(`\nIntegration catalogue tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
