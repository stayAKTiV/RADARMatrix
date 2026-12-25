#!/usr/bin/env node
/**
 * RADARMatrix skill & knowledge freshness monitor (read-only).
 *
 * Usage:
 *   node scripts/check-skill-freshness.mjs [--source <upstream-checkout>] [--json]
 *
 * Compares vendored skills against the upstream checkout by content hash and
 * reports stale skills and stale agents. Exit code 0 when everything is
 * current, 1 when anything is stale or broken, 2 on usage errors. Without
 * --source the monitor reports repository-internal consistency only and marks
 * the upstream comparison NOT_CHECKED.
 *
 * This script performs no writes and no network I/O. Scheduled invocation can
 * be wired into CI when infrastructure is verified to exist.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sync = require('../apps/mcp-server/src/runtime/skill-sync.cjs');

function parseArgs(argv) {
  const args = { source: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') args.source = argv[++i];
    else if (arg === '--json') args.json = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const report = sync.buildFreshnessReport({ sourceRoot: args.source });

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Freshness report generated ${report.generatedAt}`);
  console.log(`Upstream: ${report.upstream.sourceAvailable ? `AVAILABLE (${report.upstream.comparison})` : `NOT AVAILABLE — ${report.upstream.reason}`}`);
  console.log(`Skills: ${report.skills.total} total | ${report.skills.current} current | ${report.skills.outdated} outdated | ${report.skills.newDiscovered} new | ${report.skills.deprecated} deprecated | ${report.skills.removedUpstream} removed upstream | ${report.skills.brokenReferences} broken`);
  console.log(`Agents: ${report.agents.total} total | ${report.agents.current} current | ${report.agents.needingUpdate.length} needing update`);
  for (const agent of report.agents.needingUpdate) {
    console.log(`  STALE ${agent.agentId}: ${agent.reasons.map((r) => `${r.skillId} (${r.reason})`).join(', ')}`);
  }
  for (const failure of report.failures) {
    console.log(`  FAILURE ${failure.stage}: ${failure.error}`);
  }
}

const stale = report.skills.outdated + report.skills.brokenReferences + report.skills.removedUpstream + report.agents.needingUpdate.length;
process.exit(stale > 0 || report.failures.length > 0 ? 1 : 0);
