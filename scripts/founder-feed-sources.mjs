#!/usr/bin/env node
/**
 * RADARMatrix Founder Source Command — CLI.
 *
 * Feeds new sources (URLs, documents, notes) into the Data-Metrics Tutoring
 * Engine. Sources are stored with origin "founder" and picked up by the next
 * daily tutoring cycle. Default-deny: requires RADARMATRIX_FOUNDER_ACTOR to be
 * set to the acting founder id (the authorizer approves only that actor).
 *
 * Usage:
 *   RADARMATRIX_FOUNDER_ACTOR=founder node scripts/founder-feed-sources.mjs --store .radarmatrix/tutoring-sources.json --sources new-sources.json
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const cmd = require('../apps/mcp-server/src/runtime/founder-source-command.cjs');

const args = { store: '.radarmatrix/tutoring-sources.json', sources: null, json: false };
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--store') args.store = process.argv[++i];
  else if (process.argv[i] === '--sources') args.sources = process.argv[++i];
  else if (process.argv[i] === '--json') args.json = true;
}
if (!args.sources) {
  console.error('--sources file.json is required');
  process.exit(2);
}
const actorId = process.env.RADARMATRIX_FOUNDER_ACTOR;
const sources = JSON.parse(readFileSync(args.sources, 'utf8'));
const store = cmd.createFileSourceStore({ filePath: args.store });
const receipt = await cmd.submitFounderSources({
  sources,
  actorId,
  authorization: 'cli-founder-session',
  authorizer: async ({ actorId: actor }) => Boolean(actorId) && actor === actorId,
  store,
});
if (args.json) console.log(JSON.stringify(receipt, null, 2));
else {
  console.log(`Founder sources: accepted ${receipt.acceptedCount}, rejected ${receipt.rejectedCount}`);
  for (const r of receipt.rejected) console.log(`  - rejected[${r.index}] ${r.code}: ${r.message}`);
}
process.exit(receipt.rejectedCount > 0 ? 1 : 0);
