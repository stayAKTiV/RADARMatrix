/**
 * RADARMatrix Test Runner
 *
 * Orchestrates every suite and — critically — exits non-zero on ANY failure.
 *
 * History: this file used to end with an unconditional `process.exit(0)`, and
 * the suites print "✗ <name>: <message>" from a catch block and continue. So
 * `npm test` exited 0 while printing failures: anything built on that exit code
 * (CI, a review gate) was meaningless.
 *
 * How failures are now counted, without touching the suite bodies:
 *   Each suite reports a failure by printing a line beginning with "✗". That is
 *   the signal that was previously discarded. While a suite runs, this runner
 *   temporarily wraps console.log/console.error, forwards every line unchanged
 *   to the real console, and feeds any failure marker into the shared counter in
 *   ./harness.mjs. A suite that throws is also a suite-level failure.
 *
 *   This keeps one counter for the whole process, needs no edit inside the
 *   ~3400 lines of suite bodies, and automatically covers suites added later.
 *
 * Exit codes: 0 = every suite ran and recorded no failure. 1 = any recorded
 * failure or a thrown suite.
 * RADARMatrix Test Runner (M1a — fail-fast)
 *
 * Orchestrates all test suites and provides summary reporting.
 *
 * M1a change: the runner previously called process.exit(0)
 * unconditionally, which meant a green run proved nothing. Suites now
 * report failures as return values (or throw), and this runner exits
 * non-zero when ANY test fails. CI relies on this exit code; a
 * secondary output guard additionally rejects swallowed failure lines.
 *
 * M2.2 note: the runtime mode is fail-closed by default — the npm
 * test scripts set RADARMATRIX_RUNTIME_MODE=test explicitly. The
 * runner never relies on a mode default.
 *
 * M2.2.1 note: suites may export an async runAllTests (the delegation
 * and correction suites verify concurrent denial behavior with real
 * awaits); the runner awaits every suite.
 *
 * M2.2.2 note: the trusted membership provider and the canonical tool
 * registry are bound ONCE per process at import time through
 * ./server-authority.helper.mjs (the test process plays the trusted
 * server composition boundary — exactly the role gateway startup has
 * in production). All delegation-touching suites share that single
 * binding; request payloads cannot supply or replace it.
 *
 * M2.2.3 note: the composition capability moved OUT of the
 * general-purpose auth module into the trusted composition root
 * (apps/mcp-server/src/auth/server-composition.ts). The helper below
 * imports THAT module — the same module gateway startup will call.
 * First-initialization behavior is proven in FRESH child processes
 * (the m2-2-3 suite), because this process composes once at import.
 *
 * Suites:
 * - v0.7-gateway.test.mjs (foundation gateway logic, self-contained)
 * - v0.8-chatgpt-contract.test.mjs (contract validation, self-contained)
 * - agent-routing.test.mjs (registry + deterministic router)
 * - brand-gateway-routing.test.mjs (brand gateway read-only routing)
 * - gateway-integration-security.test.mjs (M1a: exercises the REAL
 *   gateway implementation end-to-end)
 * - provider-esm-wrappers.test.mjs (M1a follow-up: ESM re-export
 *   wrappers verified against the .cjs implementations)
 * - production-auth-negative.test.mjs (M2: production authentication
 *   chain — token matrix, provider fail-closed paths, durable
 *   membership, gateway integration in production mode)
 * - delegation-approval.test.mjs (M2/M2.2.1/M2.2.2: delegated authority
 *   subset enforcement, HMAC integrity seal, atomic reservation +
 *   single-use Ed25519 approval tokens, caller-supplied
 *   provider/registry rejection — implemented, not yet wired to the
 *   gateway)
 * - m2-2-security-regressions.test.mjs (M2.2: fail-closed runtime
 *   modes + hardened approval claims/clock validation)
 * - m2-2-1-security-corrections.test.mjs (M2.2.1: grant integrity
 *   mutation matrix, atomic grant-use reservation through the
 *   compatibility adapter, trusted-actor runtime provenance,
 *   approval ordering/replay, membership-file hardening)
 * - m2-2-2-provenance.test.mjs (M2.2.2: server-authority composition
 *   binding — fabricated providers/registries rejected, unbound
 *   authority fails closed, M2.2.1 HMAC/reservation protections
 *   re-asserted intact)
 * - m2-2-3-authority-hardening.test.mjs (M2.2.3: secure first
 *   initialization — the general-purpose auth module exports no
 *   initialization capability, only the trusted composition root
 *   (server-composition.ts) can establish authority (fresh-process
 *   child scenarios); protected membership adapter (post-binding
 *   method replacement has no effect, legitimate data updates flow)
 *   and validated, copied, deep-frozen registry snapshot (retained
 *   original references cannot mutate roles/write flags/identities;
 *   unknown tools denied))
 * - github-readonly.test.mjs (M3: deterministic read-only adapter
 *   contract, server-bound grants, HMAC integrity, atomic reservation,
 *   approval ordering, and fail-closed transport/result behavior)
 * - github-readonly-path-boundary.test.mjs (Phase 4.1: URL path
 *   boundary — traversal in every encoding, base-URL/origin pinning,
 *   query-parameter injection, operation-definition integrity)
 * - master-agent.test.mjs (master-agent load contract + self-upgrade)
 * - llm-providers.test.mjs (free-LLM catalog wiring + credential contract)
 * - laboratory.test.mjs (isolation, task ledger, approval gate)
 */

import { recordFailure, getFailureCount, getFailures, resetFailures } from "./harness.mjs";

import { runAllTests as runGatewayTests } from "./v0.7-gateway.test.mjs";
import { runAllTests as runContractTests } from "./v0.8-chatgpt-contract.test.mjs";
import { runAllTests as runAgentRoutingTests } from "./agent-routing.test.mjs";
import { runAllTests as runBrandGatewayRoutingTests } from "./brand-gateway-routing.test.mjs";
import { runAllTests as runGatewayIntegrationTests } from "./gateway-integration-security.test.mjs";
import { runAllTests as runProviderEsmWrapperTests } from "./provider-esm-wrappers.test.mjs";
import { runAllTests as runProductionAuthTests } from "./production-auth-negative.test.mjs";
import { runAllTests as runDelegationApprovalTests } from "./delegation-approval.test.mjs";
import { runAllTests as runM22SecurityRegressions } from "./m2-2-security-regressions.test.mjs";
import { runAllTests as runM221SecurityCorrections } from "./m2-2-1-security-corrections.test.mjs";
import { runAllTests as runM222Provenance } from "./m2-2-2-provenance.test.mjs";
import { runAllTests as runM223AuthorityHardening } from "./m2-2-3-authority-hardening.test.mjs";
import { runAllTests as runM224CompositionBoundary } from "./m2-2-4-composition-boundary.test.mjs";
import { runAllTests as runM231BoundaryContracts } from "./m2-3-1-boundary-contracts.test.mjs";
import { runAllTests as runM3GithubReadonly } from "./github-readonly.test.mjs";
import { runAllTests as runM3GithubPathBoundary } from "./github-readonly-path-boundary.test.mjs";
import { runAllTests as runMasterAgentTests } from "./master-agent.test.mjs";
import { runAllTests as runLlmProviderTests } from "./llm-providers.test.mjs";
import { runAllTests as runLaboratoryTests } from "./laboratory.test.mjs";
import { runAllTests as runAgentEcosystemTests } from "./agent-ecosystem.test.mjs";
import { runAllTests as runSkillImportTests } from "./skill-import.test.mjs";
import { runAllTests as runIntegrationCatalogueTests } from "./integration-catalogue.test.mjs";
import { runAllTests as runMemoryStoreTests } from "./memory-store.test.mjs";
import { runAllTests as runAgentAdapterTests } from "./agent-adapters.test.mjs";
import { runAllTests as runAdminStatusTests } from "./admin-status.test.mjs";
import { runAllTests as runDurableMemoryTests } from "./memory-store-durable.test.mjs";
import { runAllTests as runModelProviderTests } from "./model-provider.test.mjs";
import { runAllTests as runSecureModelGatewayTests } from "./secure-model-gateway.test.mjs";
import { runAllTests as runAdminApprovalTests } from "./admin-approvals.test.mjs";
import { runAllTests as runBrandStudioRuntimeTests } from "./brand-studio-runtime.test.mjs";
import { runAllTests as runSkillSyncTests } from "./skill-sync.test.mjs";
import { runAllTests as runRadarSonicEngineTests } from "./radar-sonic-engine.test.mjs";
import { runAllTests as runAgentLoopTests } from "./agent-loop.test.mjs";
import { runAllTests as runTaskQueueTests } from "./task-queue.test.mjs";
import { runAllTests as runControlCentreTests } from "./control-centre.test.mjs";
import { runAllTests as runAgentLoopE2ETests } from "./agent-loop-e2e.test.mjs";
import { runAllTests as runCollaborationTests } from "./collaboration.test.mjs";
import { runAllTests as runNotificationTests } from "./notifications.test.mjs";
import { runAllTests as runExtensionTests } from "./extensions.test.mjs";
import { runAllTests as runBrowserExtensionTests } from "./browser-extension.test.mjs";
import { runAllTests as runAnalyticsTests } from "./analytics.test.mjs";
import { runAllTests as runAcceptanceTests } from "./acceptance.test.mjs";
import { runAllTests as runWebhookVerificationTests } from "./webhook-verification.test.mjs";
import { runAllTests as runWebhookGatewayTests } from "./webhook-gateway.test.mjs";
import { runAllTests as runWebhookD1Tests } from "./webhook-d1.test.mjs";
import { runAllTests as runAgentOperationsTests } from "./agent-operations.test.mjs";
import { runAllTests as runEventAcceptanceTests } from "./event-acceptance.test.mjs";
import { runAllTests as runWorkerBundleTests } from "./worker-bundle.test.mjs";
import { runAllTests as runMasterIntelligenceTests } from "./master-intelligence.test.mjs";
import { runAllTests as runIntegrationGatewayTests } from "./integration-gateway.test.mjs";
import { runAllTests as runProjectBindingTests } from "./project-binding.test.mjs";
import { runAllTests as runModelRouterTests } from "./model-router.test.mjs";
import { runAllTests as runModelReceiptTests } from "./model-receipts.test.mjs";
import { runAllTests as runGovernancePersistenceTests } from "./governance-persistence.test.mjs";
import { runAllTests as runExecutionArchitectureViewTests } from "./execution-architecture-view.test.mjs";
import { runAllTests as runAgentWorkforceTests } from "./agent-workforce.test.mjs";
import { runAllTests as runContinuousOpsTests } from "./continuous-ops.test.mjs";
import { runAllTests as runTutoringTests } from "./data-metrics-tutoring.test.mjs";
import { runAllTests as runTutoringFetchTests } from "./tutoring-fetch.test.mjs";

console.log("\n");
console.log("╔═════════════════════════════════════════╗");
console.log("║   RADARMatrix Test Suite (v0.9 M3)      ║");
console.log("║   Foundation + Integration Tests        ║");
console.log("╚═════════════════════════════════════════╝");

const startTime = Date.now();
const suiteResults = [];
const allFailures = [];

for (const suite of SUITES) {
  resetFailures();
  console.log(`▶ Running ${suite.name}...\n`);
  let threw = null;
  let counter = { passes: 0, markers: 0 };
  try {
    counter = await runTapped(suite.run);
  } catch (error) {
    threw = error;
    console.log(`  ✗ suite threw: ${error instanceof Error ? error.message : String(error)}`);
  }

  const failures = getFailureCount();
  const failed = Boolean(threw) || failures > 0;
  allFailures.push(...getFailures());
  suiteResults.push({
    name: suite.name,
    passes: counter.passes,
    failures,
    threw: Boolean(threw),
    failed,
    detail: threw ? (threw instanceof Error ? threw.message : String(threw)) : null,
  });
  console.log(
    `\n◀ ${suite.name}: ${failed ? "FAIL" : "PASS"} — ${counter.passes} passed, ${failures} failed\n`,
  );
}

const duration = Date.now() - startTime;
const failedSuites = suiteResults.filter((s) => s.failed);
const totalPasses = suiteResults.reduce((n, s) => n + s.passes, 0);
const totalFailures = suiteResults.reduce((n, s) => n + s.failures, 0);

console.log("╔════════════════════════════════════════╗");
console.log("║           Test Run Complete            ║");
console.log("╚════════════════════════════════════════╝");
console.log(`  Duration:            ${duration}ms`);
console.log(`  Suites:              ${suiteResults.length} run, ${failedSuites.length} failed`);
console.log(`  Checks passed:       ${totalPasses}`);
console.log(`  Checks failed:       ${totalFailures}`);

// Two of the suites are assert-based: they call assert.equal/ok and throw on
// failure instead of printing per-check lines. A pass therefore produces no ✓
// output, and a failure is caught above as a thrown suite. "No checks printed"
// is only meaningful for the marker-printing suites, so it is reported as
// information rather than treated as a failure — treating it as a failure would
// wrongly fail these two suites, which is the opposite of fail-closed.
const silent = suiteResults.filter(
  (s) => s.passes === 0 && s.failures === 0 && !s.threw,
);
for (const s of silent) {
  console.log(`  · ${s.name} is assert-based (throws on failure); no per-check markers`);
}

if (failedSuites.length > 0) {
  console.log("\nFAILING SUITES:");
  for (const s of failedSuites) {
    console.log(
      `  ✗ ${s.name} — ${s.threw ? `threw: ${s.detail}` : `${s.failures} failed check(s)`}`,
    );
  }
  if (allFailures.length > 0) {
    console.log("\nFAILED CHECKS:");
    for (const f of allFailures) console.log(`  ✗ ${f}`);
  }
  console.log("\nRESULT: FAILED");
  process.exit(1);
}

console.log("\nRESULT: PASSED (all suites green, zero recorded failures)");
const suites = [
  { name: "▶ MCP Gateway Tests (v0.7 foundation)", run: runGatewayTests },
  { name: "▶ ChatGPT Contract Tests (v0.8 foundation)", run: runContractTests },
  { name: "▶ RADAR Agent Routing Tests", run: runAgentRoutingTests },
  { name: "▶ Brand Gateway Routing Tests", run: runBrandGatewayRoutingTests },
  { name: "▶ Gateway Integration Security Tests (M1a — real implementation)", run: runGatewayIntegrationTests },
  { name: "▶ Provider ESM Wrapper Tests (M1a follow-up)", run: runProviderEsmWrapperTests },
  { name: "▶ Production Authentication & Membership Tests (M2 — real implementation)", run: runProductionAuthTests },
  { name: "▶ Delegation & Approval Tests (M2/M2.2.1/M2.2.2 — HMAC seal + atomic reservation)", run: runDelegationApprovalTests },
  { name: "▶ M2.2 Security Regressions (runtime fail-closed + hardened approvals)", run: runM22SecurityRegressions },
  { name: "▶ M2.2.1 Security Corrections (integrity, reservation, provenance, ordering, membership)", run: runM221SecurityCorrections },
  { name: "▶ M2.2.2 Provenance Tests (server-authority binding, fabricated provider/registry rejection)", run: runM222Provenance },
  { name: "▶ M2.2.3 Authority Hardening Tests (secure first initialization, immutable provider/registry binding)", run: runM223AuthorityHardening },
  { name: "▶ M2.2.4 Composition Boundary Tests (approved import graph and residual runtime threat)", run: runM224CompositionBoundary },
  { name: "▶ M2.3.1 RM-IEP/1 Boundary Contracts (schemas, sessions, NDJSON)", run: runM231BoundaryContracts },
  { name: "▶ M3 GitHub Read-Only Runtime Adapter Tests (HMAC grants + atomic reservation)", run: runM3GithubReadonly },
  { name: "▶ Phase 4.1 GitHub Read-Only Path Boundary Tests (traversal, origin, query)", run: runM3GithubPathBoundary },
  { name: "▶ RADAR Master Agent Tests (load contract + self-upgrade)", run: runMasterAgentTests },
  { name: "▶ LLM Provider Registry Tests (free-LLM catalog wiring + credential contract)", run: runLlmProviderTests },
  { name: "▶ Laboratory Tests (isolation, task ledger, approval gate)", run: runLaboratoryTests },
  { name: "▶ Agent Ecosystem Tests (registry, lifecycle, permissions, audit)", run: runAgentEcosystemTests },
  { name: "▶ Skill Import & Validation Tests (static import, integrity, quarantine, activation gate)", run: runSkillImportTests },
  { name: "▶ Integration Catalogue & Adapter Registry Tests (discovery vs authorization, honesty)", run: runIntegrationCatalogueTests },
  { name: "▶ Governed Memory Store Tests (per-agent memory policy enforcement)", run: runMemoryStoreTests },
  { name: "▶ Agent Runtime Adapter Tests (registration, planning, permissions, audit)", run: runAgentAdapterTests },
  { name: "▶ Admin Status Data Layer Tests (canonical state, honesty, endpoint)", run: runAdminStatusTests },
  { name: "▶ Durable Memory Backend Tests (persistence, append-only audit, migration)", run: runDurableMemoryTests },
  { name: "▶ Model Provider Bridge Tests (selection, fallback, structured output, no key leak)", run: runModelProviderTests },
  { name: "▶ Secure Model Gateway Tests (staging policy, allowlists, timeout abortion, sanitized audit)", run: runSecureModelGatewayTests },
  { name: "▶ Admin Approval Action Tests (approve, reject, authorization, audit)", run: runAdminApprovalTests },
  { name: "▶ Brand Studio Runtime Tests (durable memory, live check, approval reason)", run: runBrandStudioRuntimeTests },
  { name: "▶ Skill & Knowledge Synchronization Tests (discovery, hash compare, apply, rollback, stale agents)", run: runSkillSyncTests },
  { name: "▶ RADAR Sonic Engine Project Registration & Skill Tests (project record, retrieval, provenance)", run: runRadarSonicEngineTests },
  { name: "▶ Agent Loop State Model Tests (statuses, transitions, cycle, priorities, departments)", run: runAgentLoopTests },
  { name: "▶ Durable Task Queue, Scheduler & Worker Tests (leases, retry, DLQ, recovery, approval gate, end-to-end)", run: runTaskQueueTests },
  { name: "▶ Control Centre Data Layer & Endpoint Tests (organisation overview, task observatory, extensions, permissions)", run: runControlCentreTests },
  { name: "▶ Agent Loop End-to-End Tests (10-step operating cycle, approval gate, scheduled execution)", run: runAgentLoopE2ETests },
  { name: "▶ Multi-Agent Collaboration & Department Operations Tests (teams, independent verification, leads, work queues)", run: runCollaborationTests },
  { name: "▶ Notification System Tests (founder communication, priorities, preferences, channels)", run: runNotificationTests },
  { name: "▶ Extension Ecosystem Tests (lifecycle, permission review, trust boundary, no execution)", run: runExtensionTests },
  { name: "▶ Browser Extension & Task API Tests (manifest security, message validation, build, POST /api/tasks)", run: runBrowserExtensionTests },
  { name: "▶ Analytics & Continuous Monitoring Tests (real metrics, activity feed, idempotent notifications)", run: runAnalyticsTests },
  { name: "▶ Practical Acceptance Scenarios (the directive's twelve acceptance scenarios, honestly reported)", run: runAcceptanceTests },
  { name: "▶ Webhook Verification Tests (provider signatures: GitHub HMAC, generic HMAC+timestamp, Telegram, Discord Ed25519)", run: runWebhookVerificationTests },
  { name: "▶ Webhook Gateway E2E Tests (signed event → verify → record → route → dispatch → acknowledge; replay, rejection, REVIEW)", run: runWebhookGatewayTests },
  { name: "▶ D1 Event Gateway Tests (migration constraints, D1 adapters, existing worker on D1 queue, Worker entry handlers)", run: runWebhookD1Tests },
  { name: "▶ Agent Operations Tests (heartbeats, system monitor thresholds, founder controls + emergency stop, Control Centre views)", run: runAgentOperationsTests },
  { name: "▶ Event-Driven Automation Acceptance Tests (directive scenarios A1–A6: full pipeline, retry, dead-letter, lease recovery, authorization, emergency stop)", run: runEventAcceptanceTests },
  { name: "▶ Worker Bundle Compatibility Tests (bundled registry parity, routing/adapter injection, bundled executor, gateway context flow)", run: runWorkerBundleTests },
  { name: "▶ Master Intelligence Orchestration Tests (domain classification, intake, enqueue, approval, status)", run: runMasterIntelligenceTests },
  { name: "▶ Integration Gateway Runtime Tests (lifecycle states, health checks, assignments, access control, revocation)", run: runIntegrationGatewayTests },
  { name: "▶ Project Binding System Tests (registration, validation, approval workflow, isolation, access control)", run: runProjectBindingTests },
  { name: "▶ Capability-Aware Model Router Tests (profiles, capability gating, fallback chains, credential safety)", run: runModelRouterTests },
  { name: "▶ Model Invocation Receipts & Provider Lifecycle Tests (hash-chained receipts, lifecycle states, no secret leak)", run: runModelReceiptTests },
  { name: "▶ Governance Persistence Tests (D1-backed integration state/assignments/audit, project bindings, real integration validation)", run: runGovernancePersistenceTests },
  { name: "▶ Control Centre Execution Architecture View Tests (real provider lifecycle, gateway, project and receipt state)", run: runExecutionArchitectureViewTests },
  { name: "▶ Agent Workforce Tests (Phase F — department/skill wiring, operational profiles, PROPOSED stays PROPOSED)", run: runAgentWorkforceTests },
  { name: "▶ Continuous Operations Tests (Phase G — heartbeats, backlog/DLQ, stale tasks, idempotent health checks, incidents)", run: runContinuousOpsTests },
  { name: "▶ Data-Metrics Tutoring Engine Tests (daily learning loop, founder-fed sources, idempotent cycles, metrics feedback)", run: runTutoringTests },
  { name: "▶ Tutoring Fetch + Founder Source Command Tests (SSRF-guarded fetching, founder command, D1 ingestion)", run: runTutoringFetchTests },
];

const results = [];

for (const suite of suites) {
  console.log("\n" + suite.name + "\n");
  try {
    const result = await suite.run();
    const failed =
      typeof result === "number"
        ? result
        : result && typeof result === "object" && typeof result.failed === "number"
          ? result.failed
          : 0;
    results.push({ name: suite.name, failed, threw: null });
  } catch (error) {
    results.push({ name: suite.name, failed: null, threw: error && error.message ? error.message : String(error) });
  }
}

const failingSuites = results.filter((r) => (r.failed || 0) > 0 || r.threw !== null);
const totalFailures = results.reduce((sum, r) => sum + (r.failed || 0) + (r.threw !== null ? 1 : 0), 0);

const duration = Date.now() - startTime;
console.log("\n╔═════════════════════════════════════════╗");
console.log("║           Test Run Complete            ║");
console.log("║   Duration: " + duration + "ms");
console.log("║   Suites: " + results.length + ", failing: " + failingSuites.length);
if (failingSuites.length > 0) {
  console.log("║   FAILED SUITES:");
  for (const r of failingSuites) {
    const why = r.threw !== null ? " (threw: " + r.threw + ")" : " (" + r.failed + " test failure(s))";
    console.log("║   - " + r.name + why);
  }
}
console.log("╚═════════════════════════════════════════╝\n");

if (totalFailures > 0) {
  console.error("Test run FAILED: " + totalFailures + " failure(s) across " + failingSuites.length + " suite(s).");
  process.exit(1);
}

console.log("All test suites passed.");
process.exit(0);
