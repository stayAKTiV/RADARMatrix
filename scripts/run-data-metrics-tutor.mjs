#!/usr/bin/env node
/**
 * RADARMatrix Data-Metrics Tutoring Engine — daily runner.
 *
 * Runs one tutoring cycle for a UTC day (default: today) against the local
 * registries and a founder-fed sources file (JSON array). Prints the cycle
 * metrics and the next sourcing queries. Read-only: it never posts, publishes
 * or changes credentials.
 *
 * Usage:
 *   node scripts/run-data-metrics-tutor.mjs [--day YYYY-MM-DD] [--sources file.json] [--json]
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const tutor = require('../apps/mcp-server/src/runtime/data-metrics-tutoring.cjs');

const args = { day: new Date().toISOString().slice(0, 10), sources: null, json: false };
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--day') args.day = process.argv[++i];
  else if (process.argv[i] === '--sources') args.sources = process.argv[++i];
  else if (process.argv[i] === '--json') args.json = true;
}

const sources = args.sources ? JSON.parse(readFileSync(args.sources, 'utf8')) : [];
const result = tutor.runTutoringCycle({ day: args.day, sources });

if (args.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`Tutoring cycle ${result.cycleId}`);
  console.log(`Agents: ${result.metrics.agentsTotal} | tutored: ${result.metrics.agentsTutored} | with gaps: ${result.metrics.agentsWithGaps} | coverage: ${result.metrics.coverage}`);
  console.log(`Sources: ${result.metrics.sourcesTotal} (founder-fed: ${result.metrics.founderSources}) | lessons: ${result.metrics.lessonsTotal} | gaps: ${result.metrics.gapsTotal}`);
  console.log(`Next sourcing queries: ${result.nextQueries.length}`);
  for (const q of result.nextQueries.slice(0, 10)) console.log(`  - [${q.reason}] ${q.query}`);
}
