/**
 * Channel identity recording for the Naruto Shippuden Shorts engine.
 *
 * The identity is written only by an explicit operator check. These tests pin
 * the two honesty rules that matter:
 *   - an identity check never implies the upload scope was verified
 *   - an unrecorded channel is reported as pending, never as connected
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../apps/naruto-fight-archive/src/store.mjs';
import { handleShortsRoute } from '../apps/matrix-api/shorts-routes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const archivePath = resolve(repoRoot, 'apps/naruto-fight-archive/catalogue.json');

function callOps(storePath) {
  let status = null;
  let payload = null;
  const request = { method: 'GET', headers: {} };
  const response = {
    writeHead(code) { status = code; },
    end(body) { payload = JSON.parse(body); },
  };
  const handled = handleShortsRoute({
    request,
    response,
    url: new URL('http://localhost/api/shorts/ops'),
    sendJson: (_req, _res, code, body) => { status = code; payload = body; },
    archivePath,
    storePath,
  });
  assert.equal(handled, true);
  return { status, payload };
}

test('store: an unrecorded channel reports no identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-identity-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    assert.equal(store.getChannelIdentity(), null);
    assert.equal(store.summary().youtube.channelId, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('store: recording an identity does not mark the upload scope verified', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-identity-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    store.recordChannelIdentity({
      channelId: 'UCFDEl--Hs9d3M3I8oPXzOSA',
      channelTitle: 'AKASTUKI🌀',
      channelUrl: 'https://www.youtube.com/channel/UCFDEl--Hs9d3M3I8oPXzOSA',
      subscribers: 15,
      publicVideos: 0,
      totalViews: 5,
      verifiedBy: 'ANZENGE',
      source: 'windsor.ai',
    });
    const identity = store.getChannelIdentity();
    assert.equal(identity.channelId, 'UCFDEl--Hs9d3M3I8oPXzOSA');
    assert.equal(identity.identityVerified, true);
    assert.equal(identity.scopesVerified, false);
    assert.equal(identity.scopes, null);

    // Scopes are recorded only by a separate, explicit verification.
    store.recordScopeVerification({ scopes: ['https://www.googleapis.com/auth/youtube.upload'] });
    assert.equal(store.getChannelIdentity().scopesVerified, true);
    assert.deepEqual(store.getChannelIdentity().scopes, ['https://www.googleapis.com/auth/youtube.upload']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ops route: reports pending when no channel is recorded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-identity-'));
  try {
    const { status, payload } = callOps(join(dir, 'ops.json'));
    assert.equal(status, 200);
    assert.equal(payload.data.youtube.connectionStatus, 'pending_authorisation');
    assert.equal(payload.data.youtube.channelId, null);
    assert.equal(payload.data.youtube.uploadScopeVerified, false);
    assert.equal(payload.data.channel.publishingEnabled, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ops route: reports the recorded channel and keeps the scope unverified', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-identity-'));
  try {
    const storePath = join(dir, 'ops.json');
    const store = createStore({ filePath: storePath });
    store.recordChannelIdentity({
      channelId: 'UCFDEl--Hs9d3M3I8oPXzOSA',
      channelTitle: 'AKASTUKI🌀',
      channelUrl: 'https://www.youtube.com/channel/UCFDEl--Hs9d3M3I8oPXzOSA',
      subscribers: 15,
      publicVideos: 0,
      totalViews: 5,
      verifiedBy: 'ANZENGE',
      source: 'windsor.ai',
    });

    const { status, payload } = callOps(storePath);
    assert.equal(status, 200);
    assert.equal(payload.data.youtube.connectionStatus, 'connected');
    assert.equal(payload.data.youtube.channelId, 'UCFDEl--Hs9d3M3I8oPXzOSA');
    assert.equal(payload.data.youtube.channelTitle, 'AKASTUKI🌀');
    assert.equal(payload.data.youtube.identityVerified, true);
    assert.equal(payload.data.youtube.identityVerifiedBy, 'ANZENGE');
    assert.equal(payload.data.youtube.uploadScopeVerified, false);
    assert.equal(payload.data.youtube.scopesVerified, false);
    // Publishing stays disabled regardless of the channel identity.
    assert.equal(payload.data.channel.publishingEnabled, false);
    assert.equal(payload.data.channel.publicUploadsEnabled, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
