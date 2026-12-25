#!/usr/bin/env node
/**
 * Record the verified YouTube channel identity in the Shorts operations ledger.
 *
 * The identity is supplied by an operator who has read it from the connected
 * Google account. This script does NOT call Google and does NOT accept a token:
 * it writes the identity fields only, and leaves `scopesVerified` false until
 * the granted scopes have been read back separately (see
 * scripts/youtube-verify-channel.mjs and --scopes).
 *
 * Usage:
 *   node scripts/record-youtube-channel.mjs \
 *     --channel-id UCFDEl--Hs9d3M3I8oPXzOSA \
 *     --title "AKASTUKI🌀" \
 *     --url https://www.youtube.com/channel/UCFDEl--Hs9d3M3I8oPXzOSA \
 *     --subscribers 15 --public-videos 0 --total-views 5 \
 *     --verified-by ANZENGE --source windsor.ai
 *
 * Optional (only when the scopes were actually read back from Google):
 *   --scopes "https://www.googleapis.com/auth/youtube.upload,https://www.googleapis.com/auth/youtube.readonly,https://www.googleapis.com/auth/yt-analytics.readonly"
 *
 * The ledger path defaults to apps/naruto-fight-archive/.runtime/operations.json
 * and can be overridden with RADARMATRIX_SHORTS_STORE.
 */

import { resolve } from 'node:path';
import { createStore } from '../apps/naruto-fight-archive/src/store.mjs';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) return fallback;
  return value;
}

function intArg(name) {
  const raw = arg(name);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

const channelId = arg('channel-id');
if (!channelId) {
  console.error('Missing --channel-id. Nothing was recorded.');
  process.exit(2);
}

const storePath = process.env.RADARMATRIX_SHORTS_STORE
  ? resolve(process.env.RADARMATRIX_SHORTS_STORE)
  : resolve(process.cwd(), 'apps/naruto-fight-archive/.runtime/operations.json');

const store = createStore({ filePath: storePath });

const identity = store.recordChannelIdentity({
  channelId,
  channelTitle: arg('title'),
  channelUrl: arg('url'),
  handle: arg('handle'),
  subscribers: intArg('subscribers'),
  publicVideos: intArg('public-videos'),
  totalViews: intArg('total-views'),
  verifiedBy: arg('verified-by'),
  source: arg('source'),
  verifiedAt: arg('verified-at') || new Date().toISOString(),
});

const scopesRaw = arg('scopes');
if (scopesRaw) {
  const scopes = scopesRaw.split(',').map((s) => s.trim()).filter(Boolean);
  store.recordScopeVerification({ scopes });
}

const final = store.getChannelIdentity();
console.log(JSON.stringify({
  recorded: true,
  store: storePath,
  channelId: final.channelId,
  channelTitle: final.channelTitle,
  channelUrl: final.channelUrl,
  identityVerified: final.identityVerified,
  identityVerifiedAt: final.identityVerifiedAt,
  identityVerifiedBy: final.identityVerifiedBy,
  identitySource: final.identitySource,
  scopesVerified: final.scopesVerified,
  scopes: final.scopes,
}, null, 2));
