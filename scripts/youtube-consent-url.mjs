#!/usr/bin/env node
/**
 * Print a Google/YouTube OAuth consent URL for the RADARMatrix Shorts channel.
 *
 * The URL is built by the same code the pipeline uses (buildConsentUrl), so the
 * scopes can never drift from what the uploader actually needs:
 *   - https://www.googleapis.com/auth/youtube.upload
 *   - https://www.googleapis.com/auth/youtube.readonly
 *   - https://www.googleapis.com/auth/yt-analytics.readonly
 *
 * No password is requested. No client secret is read or printed here — only the
 * public client_id and the redirect URI are needed to build a consent URL.
 *
 * Usage:
 *   GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_REDIRECT_URI=... \
 *     node scripts/youtube-consent-url.mjs
 *
 * Optional:
 *   GOOGLE_OAUTH_LOGIN_HINT=channel@example.com   pre-fill the account picker
 *
 * The printed URL is single-use: it carries a fresh PKCE challenge and state.
 * The matching verifier is written to stderr so the operator can complete the
 * code exchange; treat it as a secret and do not paste it into chat, issues or
 * logs.
 */

import { buildConsentUrl, createPkcePair, YOUTUBE_SCOPES } from '../apps/naruto-fight-archive/src/youtube.mjs';
import { randomBytes } from 'node:crypto';

const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
const redirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI;
const loginHint = process.env.GOOGLE_OAUTH_LOGIN_HINT || null;

if (!clientId || !redirectUri) {
  console.error(
    'Missing GOOGLE_OAUTH_CLIENT_ID and/or GOOGLE_OAUTH_REDIRECT_URI.\n' +
      'Create an OAuth 2.0 Client ID (Web application) in Google Cloud Console,\n' +
      'add the redirect URI, enable the YouTube Data API v3 and YouTube Analytics API,\n' +
      'then re-run with both variables set.'
  );
  process.exit(2);
}

const pkce = createPkcePair();
const state = randomBytes(24).toString('base64url');

const url = buildConsentUrl({ clientId, redirectUri, state, pkce, loginHint });

console.log(url);
console.error('\nScopes requested:');
for (const scope of YOUTUBE_SCOPES) console.error('  - ' + scope);
console.error('\nstate: ' + state);
console.error('code_verifier (secret, keep local): ' + pkce.verifier);
