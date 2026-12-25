#!/usr/bin/env node
/**
 * Verify the connected YouTube account before any upload.
 *
 * Reads an access token from the environment (never from argv, never printed),
 * then reports:
 *   - the granted scopes (from Google's tokeninfo endpoint)
 *   - the channel identity (id, title, handle, country, uploads playlist)
 *   - whether the grant actually carries youtube.upload
 *
 * Usage:
 *   YOUTUBE_ACCESS_TOKEN=... node scripts/youtube-verify-channel.mjs
 *
 * Exit codes:
 *   0  connection live, channel read, all three required scopes granted
 *   1  connection live but a required scope is missing
 *   2  no token supplied, or the token was rejected
 *
 * The token is never written to stdout, stderr, a file or a log line.
 */

import { createYouTubeClient, YOUTUBE_SCOPES, redact } from '../apps/naruto-fight-archive/src/youtube.mjs';

const REQUIRED_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
]);

const token = process.env.YOUTUBE_ACCESS_TOKEN;
if (!token) {
  console.error('Missing YOUTUBE_ACCESS_TOKEN. Complete the OAuth consent flow first.');
  process.exit(2);
}

async function readGrantedScopes(accessToken) {
  const response = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`tokeninfo rejected the token (${response.status}): ${redact(payload?.error || 'unknown')}`);
  }
  return String(payload.scope || '')
    .split(/\s+/)
    .filter(Boolean);
}

let granted;
try {
  granted = await readGrantedScopes(token);
} catch (error) {
  console.error('Connection check failed: ' + redact(error.message));
  process.exit(2);
}

const missing = REQUIRED_SCOPES.filter((scope) => !granted.includes(scope));

let channel;
try {
  const client = createYouTubeClient({ accessToken: token });
  channel = await client.getMyChannel();
} catch (error) {
  console.error('Channel read failed: ' + redact(error.message));
  process.exit(2);
}

console.log('Connection: LIVE');
console.log('Channel ID: ' + channel.id);
console.log('Channel name: ' + (channel.title || '(none)'));
console.log('Handle: ' + (channel.customUrl || '(none)'));
console.log('Country: ' + (channel.country || '(unset)'));
console.log('Uploads playlist: ' + (channel.uploadsPlaylistId || '(none)'));
console.log('Subscribers: ' + (channel.statistics?.subscriberCount ?? 'hidden'));
console.log('Videos: ' + (channel.statistics?.videoCount ?? 'unknown'));
console.log('');
console.log('Granted scopes:');
for (const scope of granted) console.log('  - ' + scope);
console.log('');
console.log('Required scopes:');
for (const scope of REQUIRED_SCOPES) {
  console.log('  ' + (granted.includes(scope) ? 'OK  ' : 'MISS') + ' ' + scope);
}
console.log('');
console.log('Can upload: ' + (missing.length === 0 ? 'yes (scope granted)' : 'no — missing ' + missing.join(', ')));

if (missing.length > 0) process.exit(1);
