#!/usr/bin/env node
/**
 * Generate one-time RADARMatrix founder credentials.
 *
 * Usage:
 *   RADARMATRIX_ADMIN_PASSCODE='your-passcode' node scripts/generate-founder-auth-secrets.mjs
 *
 * Run locally in a private terminal. Copy the *_HASH values into the API
 * service's secret environment, and store RADARMATRIX_API_KEY_ONCE in the
 * external client that will call the API. Never commit or paste the output.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hashAdminPasscode } from '../apps/matrix-api/founder-auth.mjs';

const passcode = process.env.RADARMATRIX_ADMIN_PASSCODE;
if (!passcode || passcode.length < 16) {
  process.stderr.write('Set RADARMATRIX_ADMIN_PASSCODE to a private passcode of at least 16 characters.\n');
  process.exit(1);
}

const apiKey = `remRADARbyREMsince2019_${randomBytes(32).toString('base64url')}`;
const output = {
  RADARMATRIX_ADMIN_PASSCODE_HASH: await hashAdminPasscode(passcode),
  RADARMATRIX_SESSION_SECRET: randomBytes(48).toString('base64url'),
  RADARMATRIX_API_KEY_SHA256: createHash('sha256').update(apiKey).digest('hex'),
  RADARMATRIX_API_KEY_ONCE: apiKey,
};

process.stdout.write('\nCopy the first three values into the RADARMatrix API service secret environment.\n');
process.stdout.write('Save RADARMATRIX_API_KEY_ONCE directly in your API client. It cannot be recovered from the server hash.\n\n');
for (const [key, value] of Object.entries(output)) process.stdout.write(`${key}=${value}\n`);
process.stdout.write('\nDo not commit this output, put it in screenshots, or send it in chat.\n');
