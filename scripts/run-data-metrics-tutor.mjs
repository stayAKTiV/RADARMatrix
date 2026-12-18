#!/usr/bin/env node
/**
 * RADARMatrix Data-Metrics Tutoring Engine — daily runner.
 *
 * Runs one tutoring cycle for a UTC day (default: today) against the local
 * registries and a founder-fed sources file (JSON array). With --fetch, the
 * content of founder-fed URL sources is fetched first (SSRF-guarded, bounded)
 * and the fetched material is ingested as sources for the cycle. Prints the
 * cycle metrics and the next sourcing queries. Read-only: it never posts,
 * publishes or changes credentials.
 *
 * Usage:
 *   node scripts/run-data-metrics-tutor.mjs [--day YYYY-MM-DD] [--sources file.json] [--fetch] [--json]
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const tutor = require('../apps/mcp-server/src/runtime/data-metrics-tutoring.cjs');

const args = { day: new Date().toISOString().slice(0, 10), sources: null, json: false, fetch: false };
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--day') args.day = process.argv[++i];
  else if (process.argv[i] === '--sources') args.sources = process.argv[++i];
  else if (process.argv[i] === '--json') args.json = true;
  else if (process.argv[i] === '--fetch') args.fetch = true;
}

let sources = args.sources ? JSON.parse(readFileSync(args.sources, 'utf8')) : [];
let fetchReport = null;
if (args.fetch) {
  const fetched = await tutor.fetchFounderSources(sources);
  sources = fetched.sources;
  fetchReport = { fetched: fetched.fetched.length, failures: fetched.failures };
}
const result = tutor.runTutoringCycle({ day: args.day, sources });
if (fetchReport) result.fetchReport = fetchReport;

if (args.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`Tutoring cycle ${result.cycleId}`);
  if (fetchReport) console.log(`Fetched: ${fetchReport.fetched} | fetch failures: ${fetchReport.failures.length}`);
  console.log(`Agents: ${result.metrics.agentsTotal} | tutored: ${result.metrics.agentsTutored} | with gaps: ${result.metrics.agentsWithGaps} | coverage: ${result.metrics.coverage}`);
  console.log(`Sources: ${result.metrics.sourcesTotal} (founder-fed: ${result.metrics.founderSources}) | lessons: ${result.metrics.lessonsTotal} | gaps: ${result.metrics.gapsTotal}`);
  console.log(`Next sourcing queries: ${result.nextQueries.length}`);
  for (const q of result.nextQueries.slice(0, 10)) console.log(`  - [${q.reason}] ${q.query}`);
}
