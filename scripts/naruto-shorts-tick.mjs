#!/usr/bin/env node
/**
 * Run one Naruto Shippuden Shorts worker tick.
 *
 * This is the engine entry point. It runs the pipeline in dry-run mode by
 * default: every gate is evaluated and every block is recorded in the ledger,
 * but no upload is attempted. Publishing is disabled in the catalogue and this
 * script refuses to upload unless BOTH the catalogue enables publishing and
 * --allow-upload is passed explicitly.
 *
 * Usage:
 *   node scripts/naruto-shorts-tick.mjs
 *   node scripts/naruto-shorts-tick.mjs --json
 *
 * Exit codes:
 *   0  tick completed (including when the queue is blocked)
 *   1  the tick threw
 *   2  the catalogue failed validation
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateCatalogue } from '../apps/naruto-fight-archive/src/archive.mjs';
import { createStore } from '../apps/naruto-fight-archive/src/store.mjs';
import { runTick } from '../apps/naruto-fight-archive/src/pipeline.mjs';

const repoRoot = resolve(import.meta.dirname, '..');
const cataloguePath = resolve(repoRoot, 'apps/naruto-fight-archive/catalogue.json');
const storePath = process.env.RADARMATRIX_SHORTS_STORE
  ? resolve(process.env.RADARMATRIX_SHORTS_STORE)
  : resolve(repoRoot, 'apps/naruto-fight-archive/.runtime/operations.json');
const mediaRoot = process.env.RADARMATRIX_SHORTS_MEDIA
  ? resolve(process.env.RADARMATRIX_SHORTS_MEDIA)
  : resolve(repoRoot, 'apps/naruto-fight-archive/.runtime/media');
const outputRoot = process.env.RADARMATRIX_SHORTS_OUTPUT
  ? resolve(process.env.RADARMATRIX_SHORTS_OUTPUT)
  : resolve(repoRoot, 'apps/naruto-fight-archive/.runtime/clips');

const catalogue = JSON.parse(readFileSync(cataloguePath, 'utf8'));
const errors = validateCatalogue(catalogue);
if (errors.length) {
  console.error('Catalogue failed validation:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(2);
}

const store = createStore({ filePath: storePath });
const identity = store.getChannelIdentity();

// Publishing stays off unless the catalogue says otherwise. The catalogue is
// validated above to require publishingEnabled === false, so this is a second
// lock on the same door.
const allowUpload = process.argv.includes('--allow-upload') && catalogue.channelProfile.publishingEnabled === true;

let report;
try {
  report = await runTick({
    catalogue,
    store,
    mediaRoot,
    outputRoot,
    client: null,
    now: new Date(),
    dryRun: !allowUpload,
  });
} catch (error) {
  console.error(`tick failed: ${error.message}`);
  process.exit(1);
}

const output = {
  ...report,
  targetChannel: identity
    ? {
        channelId: identity.channelId,
        channelTitle: identity.channelTitle,
        identityVerified: identity.identityVerified,
        scopesVerified: identity.scopesVerified,
      }
    : null,
  publishingEnabled: catalogue.channelProfile.publishingEnabled,
  uploadAttempted: allowUpload,
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(`Naruto Shorts tick — ${report.lagos.date} ${report.lagos.time} Africa/Lagos`);
  console.log(`Target channel: ${identity ? `${identity.channelTitle} (${identity.channelId})` : 'none recorded'}`);
  console.log(`Publishing enabled: ${catalogue.channelProfile.publishingEnabled} · upload attempted: ${allowUpload}`);
  console.log(`Queue: ${report.queue.total} total · ${report.queue.ready} ready · ${report.queue.blocked} blocked · ${report.queue.published} published`);
  if (report.prepared) {
    console.log(`Prepared: ${report.prepared.fightId} → ${report.prepared.status}${report.prepared.blockReason ? ` (${report.prepared.blockReason})` : ''}`);
  }
  for (const skip of report.skipped) console.log(`Skipped: ${skip.reason}`);
  console.log(`Published this tick: ${report.published.length}`);
}
