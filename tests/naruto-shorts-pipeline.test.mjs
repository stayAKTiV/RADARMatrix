import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { rightsBlockers, isRightsCleared, isRenderable, isPublishable, explainBlock } from '../apps/naruto-fight-archive/src/rights.mjs';
import { buildQueue, selectNextFight, orderFights, canRetry, retryDelayMs, isRetryDue, MAX_ATTEMPTS } from '../apps/naruto-fight-archive/src/queue.mjs';
import { createStore } from '../apps/naruto-fight-archive/src/store.mjs';
import { toLagos, dueSlot, publishableNow, slotsForDate, describeSchedule, parseSlot } from '../apps/naruto-fight-archive/src/schedule.mjs';
import { buildCaption, buildMetadata, prepareClip, publishClip, runTick } from '../apps/naruto-fight-archive/src/pipeline.mjs';
import { redact, createPkcePair, buildConsentUrl, YOUTUBE_SCOPES } from '../apps/naruto-fight-archive/src/youtube.mjs';

const catalogue = JSON.parse(await readFile(
  new URL('../apps/naruto-fight-archive/catalogue.json', import.meta.url),
  'utf8'
));

const CLEARED_RIGHTS = {
  status: 'GREEN',
  sourceClass: 'licensed',
  permittedPlatforms: ['youtube'],
  monetisationAllowed: true,
  evidenceRefs: [{ kind: 'licence', reference: 'LIC-TEST-001' }],
};

function clearedFight(overrides = {}) {
  return {
    id: 'test-fight-01',
    canonicalOrderIndex: 1,
    episodeStart: 1,
    episodeEnd: 1,
    arc: 'Test Arc',
    fightLabel: 'A vs B',
    combatants: ['A', 'B'],
    synopsis: 'A verified fight used for pipeline tests.',
    canonClassification: 'manga-canon-adaptation',
    verificationStatus: 'verified',
    workflowStatus: 'approved_for_production',
    rights: { ...CLEARED_RIGHTS },
    sourceRefs: [{ url: 'https://example.com/source' }],
    sceneSegments: [{ startSec: 0, endSec: 10 }],
    mediaAssets: [{ assetId: 'test-asset', path: 'test-source.mp4' }],
    publishedVideoIds: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Rights: fail-closed
// ---------------------------------------------------------------------------

test('rights: unknown status blocks with an explicit reason', () => {
  const blockers = rightsBlockers({ status: 'unknown', sourceClass: 'unknown' });
  assert.ok(blockers.length >= 1);
  assert.ok(blockers.some((b) => b.includes('unknown')));
  assert.equal(isRightsCleared({ status: 'unknown', sourceClass: 'unknown' }), false);
});

test('rights: GREEN without evidence references is still blocked', () => {
  const blockers = rightsBlockers({
    status: 'GREEN',
    sourceClass: 'licensed',
    permittedPlatforms: ['youtube'],
    monetisationAllowed: true,
  });
  assert.deepEqual(blockers, ['GREEN requires at least one evidence reference']);
});

test('rights: GREEN over streaming-capture footage is blocked regardless of status', () => {
  const blockers = rightsBlockers({ ...CLEARED_RIGHTS, sourceClass: 'streaming-capture' });
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], /not a lawful acquisition basis/);
});

test('rights: GREEN over DRM bypass is blocked', () => {
  assert.equal(isRightsCleared({ ...CLEARED_RIGHTS, sourceClass: 'drm-bypass' }), false);
});

test('rights: GREEN missing the target platform is blocked', () => {
  const blockers = rightsBlockers({ ...CLEARED_RIGHTS, permittedPlatforms: ['tiktok'] });
  assert.ok(blockers.some((b) => b.includes('does not permit platform "youtube"')));
});

test('rights: expired clearance is blocked', () => {
  const blockers = rightsBlockers(
    { ...CLEARED_RIGHTS, validUntil: '2020-01-01T00:00:00Z' },
    { now: new Date('2026-12-24T00:00:00Z') }
  );
  assert.ok(blockers.some((b) => b.includes('expired')));
});

test('rights: a fully evidenced GREEN record clears', () => {
  assert.deepEqual(rightsBlockers(CLEARED_RIGHTS), []);
  assert.equal(isRightsCleared(CLEARED_RIGHTS), true);
});

test('rights: AMBER and RED never clear', () => {
  assert.equal(isRightsCleared({ ...CLEARED_RIGHTS, status: 'AMBER' }), false);
  assert.equal(isRightsCleared({ ...CLEARED_RIGHTS, status: 'RED' }), false);
});

test('rights: renderable requires verification, scene boundaries and media independently', () => {
  assert.equal(isRenderable(clearedFight()), true);
  assert.equal(isRenderable(clearedFight({ verificationStatus: 'candidate' })), false);
  assert.equal(isRenderable(clearedFight({ sceneSegments: [] })), false);
  assert.equal(isRenderable(clearedFight({ mediaAssets: [] })), false);
});

test('rights: publishable requires QC pass and a named human approval', () => {
  const fight = clearedFight();
  const base = { outputPath: '/tmp/x.mp4', qualityControl: { passed: true }, approval: { approved: true, approvedBy: 'founder' } };
  assert.equal(isPublishable(fight, base), true);
  assert.equal(isPublishable(fight, { ...base, qualityControl: { passed: false } }), false);
  assert.equal(isPublishable(fight, { ...base, approval: { approved: false, approvedBy: null } }), false);
  assert.equal(isPublishable(fight, { ...base, approval: { approved: true, approvedBy: null } }), false);
});

test('rights: explainBlock always returns a non-empty reason for a blocked fight', () => {
  const reason = explainBlock(catalogue.fights[0], null);
  assert.ok(reason.length > 0);
  assert.match(reason, /not verified|unknown/);
});

// ---------------------------------------------------------------------------
// Queue: chronological, no skipping, no duplicates
// ---------------------------------------------------------------------------

test('queue: the 33 seeded candidates are all blocked and none is ready', () => {
  const queue = buildQueue(catalogue.fights, { cursor: 0 });
  assert.equal(queue.total, 33);
  assert.equal(queue.readyCount, 0);
  assert.equal(queue.blockedCount, 33);
  assert.equal(queue.next, null);
  assert.equal(queue.blocker.id, 'ns-kazekage-01');
});

test('queue: selectNextFight returns null while the first fight is unresolved', () => {
  assert.equal(selectNextFight(catalogue.fights, { cursor: 0 }), null);
});

test('queue: refuses to skip an earlier blocked fight to reach a later ready one', () => {
  const blocked = clearedFight({ id: 'first', canonicalOrderIndex: 1, rights: { ...CLEARED_RIGHTS, status: 'AMBER' } });
  const ready = clearedFight({ id: 'second', canonicalOrderIndex: 2 });
  assert.equal(selectNextFight([ready, blocked], { cursor: 0 }), null);
  // Once the cursor has passed the blocked fight, the ready one is selectable.
  assert.equal(selectNextFight([ready, blocked], { cursor: 1 })?.id, 'second');
});

test('queue: orderFights sorts by canonical order without mutating input', () => {
  const input = [clearedFight({ id: 'b', canonicalOrderIndex: 2 }), clearedFight({ id: 'a', canonicalOrderIndex: 1 })];
  const ordered = orderFights(input);
  assert.deepEqual(ordered.map((f) => f.id), ['a', 'b']);
  assert.deepEqual(input.map((f) => f.id), ['b', 'a']);
});

test('queue: retry is bounded and backs off', () => {
  assert.equal(canRetry({ status: 'failed', attempts: 1 }), true);
  assert.equal(canRetry({ status: 'failed', attempts: MAX_ATTEMPTS }), false);
  assert.equal(canRetry({ status: 'published', attempts: 1 }), false);
  assert.ok(retryDelayMs(2) > retryDelayMs(1));
  assert.equal(retryDelayMs(99), 60 * 60_000);
  const job = { status: 'failed', attempts: 1, lastAttemptAt: new Date('2026-12-24T00:00:00Z').toISOString() };
  assert.equal(isRetryDue(job, new Date('2026-12-24T00:00:30Z')), false);
  assert.equal(isRetryDue(job, new Date('2026-12-24T00:02:00Z')), true);
});

// ---------------------------------------------------------------------------
// Store: persistence, dedupe, cursor
// ---------------------------------------------------------------------------

test('store: persists jobs, clips, publishes and advances the cursor atomically', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-store-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    assert.equal(store.read().cursor.lastPublishedOrderIndex, 0);

    store.upsertJob('f1', { status: 'rendering' });
    assert.equal(store.read().jobs.f1.status, 'rendering');

    store.recordRenderAttempt('f1');
    assert.equal(store.read().jobs.f1.attempts, 1);

    store.saveClip('f1', { outputPath: '/tmp/f1.mp4', qualityControl: { passed: true } });
    assert.equal(store.getClip('f1').outputPath, '/tmp/f1.mp4');

    assert.equal(store.findExistingPublish('f1'), null);
    store.recordPublish('f1', { status: 'published', videoId: 'abc123', localDate: '2026-12-24' });
    assert.equal(store.findExistingPublish('f1').videoId, 'abc123');

    store.advanceCursor(1, 'f1');
    assert.equal(store.read().cursor.lastPublishedOrderIndex, 1);
    assert.equal(store.countPublishedOn('2026-12-24'), 1);
    assert.equal(store.countPublishedOn('2026-12-25'), 0);

    // A publish record without a video id is not a duplicate.
    store.recordPublish('f2', { status: 'failed', error: 'boom' });
    assert.equal(store.findExistingPublish('f2'), null);

    const summary = store.summary();
    assert.equal(summary.publishedCount, 1);
    assert.equal(summary.counters.renderAttempts, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('store: a corrupt ledger throws instead of silently resetting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-store-bad-'));
  try {
    const path = join(dir, 'ops.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, '{ not json');
    const store = createStore({ filePath: path });
    assert.throws(() => store.read(), /unreadable/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Schedule: Africa/Lagos
// ---------------------------------------------------------------------------

test('schedule: Lagos is UTC+1 and slots map correctly', () => {
  assert.deepEqual(toLagos(new Date('2026-12-24T08:00:00Z')), {
    date: '2026-12-24',
    time: '09:00',
    iso: '2026-12-24T09:00:00.000Z',
  });
  const slots = slotsForDate('2026-12-24');
  assert.deepEqual(slots.map((s) => s.slot), ['09:00', '15:00', '21:00']);
  assert.equal(slots[0].utc, '2026-12-24T08:00:00.000Z');
  assert.equal(slots[2].utc, '2026-12-24T20:00:00.000Z');
});

test('schedule: a slot is only due after its Lagos time has passed', () => {
  assert.equal(dueSlot({ now: new Date('2026-12-24T07:00:00Z') }), null); // 08:00 Lagos
  assert.equal(dueSlot({ now: new Date('2026-12-24T08:00:00Z') }), '09:00'); // 09:00 Lagos
  assert.equal(dueSlot({ now: new Date('2026-12-24T14:30:00Z') }), '15:00'); // 15:30 Lagos
  assert.equal(dueSlot({ now: new Date('2026-12-24T20:30:00Z') }), '21:00'); // 21:30 Lagos
  assert.equal(dueSlot({ now: new Date('2026-12-24T20:30:00Z'), usedSlots: ['21:00'] }), '15:00');
});

test('schedule: the daily target caps publishing and never exceeds the maximum', () => {
  const evening = new Date('2026-12-24T20:30:00Z');
  assert.equal(publishableNow({ now: evening, approvedAvailable: 10 }), 3);
  assert.equal(publishableNow({ now: evening, approvedAvailable: 1 }), 1);
  assert.equal(publishableNow({ now: evening, approvedAvailable: 0 }), 0);
  assert.equal(publishableNow({ now: evening, publishedToday: 3, approvedAvailable: 10 }), 0);
  assert.equal(publishableNow({ now: evening, publishedToday: 2, approvedAvailable: 10 }), 1);
  assert.equal(describeSchedule().timezone, 'Africa/Lagos');
  assert.throws(() => parseSlot('25:00'), /invalid slot/);
});

// ---------------------------------------------------------------------------
// Pipeline: gates are hard stops
// ---------------------------------------------------------------------------

test('pipeline: metadata is honest and names the combatants and episode', () => {
  const meta = buildMetadata(clearedFight());
  // The title is the channel caption; the description still names the episode.
  assert.match(meta.title, /A \u5bfe B/);
  assert.match(meta.description, /Episode 1/);
  assert.ok(meta.title.length <= 100);
  assert.match(meta.description, /Manga canon/);
  assert.ok(meta.tags.includes('Naruto Shippuden'));
});

test('pipeline: caption follows the channel format Shipudden N| A 対 B', () => {
  const fight = clearedFight({ episodeStart: 1, combatants: ['Naruto', 'Sasuke'] });
  assert.equal(buildCaption(fight), 'Shipudden 1| Naruto 対 Sasuke');
  // The caption is the title, and it is carried on the metadata object.
  const meta = buildMetadata(fight);
  assert.equal(meta.caption, 'Shipudden 1| Naruto 対 Sasuke');
  assert.equal(meta.title, 'Shipudden 1| Naruto 対 Sasuke');
  // Combatant order is preserved, never reordered.
  assert.equal(buildCaption(clearedFight({ episodeStart: 12, combatants: ['B', 'A'] })), 'Shipudden 12| B 対 A');
});

test('pipeline: an unverified fight is blocked and recorded, never rendered', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight({ verificationStatus: 'candidate' });
    const result = await prepareClip({ fight, store, mediaRoot: dir, outputRoot: dir });
    assert.equal(result.status, 'blocked_verification');
    assert.equal(result.clip, null);
    assert.equal(store.read().jobs[fight.id].status, 'blocked_verification');
    assert.ok(store.read().jobs[fight.id].blockReason);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: unknown rights block before any render is attempted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-rights-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight({ rights: { status: 'unknown', sourceClass: 'unknown' } });
    let rendered = false;
    const result = await prepareClip({
      fight, store, mediaRoot: dir, outputRoot: dir,
      render: async () => { rendered = true; },
    });
    assert.equal(result.status, 'blocked_rights');
    assert.equal(rendered, false, 'render must not run when rights are not cleared');
    assert.equal(store.read().jobs[fight.id].status, 'blocked_rights');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: a cleared fight reaches the approval gate and is never auto-approved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-ok-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight();
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(dir, 'test-source.mp4'), 'stub-source');

    // The renderer and QC are injected here so this test exercises the GATE
    // LOGIC without encoding video. The real ffmpeg path is covered by
    // tests/naruto-shorts-render.test.mjs, which needs a plan that permits
    // video encoding.
    const render = async ({ outputPath }) => {
      await writeFile(outputPath, 'stub');
      return { outputPath };
    };
    const qc = async () => ({
      passed: true,
      checks: [{ id: 'stub', passed: true, detail: 'injected' }],
      info: { durationSec: 10, sizeBytes: 4 },
    });

    const result = await prepareClip({ fight, store, mediaRoot: dir, outputRoot: dir, render, qc });

    assert.equal(result.status, 'awaiting_approval', `unexpected status: ${result.status} ${result.blockReason ?? ''}`);
    assert.equal(result.clip.qualityControl.passed, true);
    assert.equal(result.clip.approval.approved, false, 'approval must not be granted automatically');
    assert.equal(store.read().jobs[fight.id].status, 'awaiting_approval');
    assert.ok(store.getClip(fight.id));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: a QC failure stops the clip before the approval gate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-qc-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight();
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(dir, 'test-source.mp4'), 'stub-source');
    const render = async ({ outputPath }) => {
      await writeFile(outputPath, 'stub');
      return { outputPath };
    };
    const qc = async () => ({ passed: false, checks: [{ id: 'vertical_1080x1920', passed: false, detail: '720x1280' }], info: {} });
    const result = await prepareClip({ fight, store, mediaRoot: dir, outputRoot: dir, render, qc });
    assert.equal(result.status, 'qc_failed');
    assert.equal(store.read().jobs[fight.id].status, 'qc_failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: publish refuses an unapproved clip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-pub-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight();
    store.saveClip(fight.id, {
      outputPath: join(dir, 'x.mp4'),
      qualityControl: { passed: true },
      approval: { approved: false, approvedBy: null },
      metadata: buildMetadata(fight),
    });
    let uploaded = false;
    const client = { uploadVideo: async () => { uploaded = true; return { videoId: 'x' }; } };
    const outcome = await publishClip({ fight, store, client });
    assert.equal(outcome.status, 'blocked');
    assert.equal(uploaded, false, 'upload must not run without approval');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: publish refuses a duplicate upload for the same fight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-dup-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight();
    store.saveClip(fight.id, {
      outputPath: join(dir, 'x.mp4'),
      qualityControl: { passed: true },
      approval: { approved: true, approvedBy: 'founder' },
      metadata: buildMetadata(fight),
    });
    store.recordPublish(fight.id, { status: 'published', videoId: 'existing123' });
    let uploaded = false;
    const client = { uploadVideo: async () => { uploaded = true; return { videoId: 'new' }; } };
    const outcome = await publishClip({ fight, store, client });
    assert.equal(outcome.status, 'skipped_duplicate');
    assert.equal(outcome.videoId, 'existing123');
    assert.equal(uploaded, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: an approved clip uploads once and advances the cursor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-upload-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const fight = clearedFight();
    store.saveClip(fight.id, {
      outputPath: join(dir, 'x.mp4'),
      qualityControl: { passed: true },
      approval: { approved: true, approvedBy: 'founder' },
      metadata: buildMetadata(fight),
    });
    const client = {
      uploadVideo: async ({ privacyStatus }) => ({
        videoId: 'vid123', url: 'https://www.youtube.com/watch?v=vid123', privacyStatus, uploadStatus: 'uploaded',
      }),
    };
    const outcome = await publishClip({ fight, store, client, privacyStatus: 'private' });
    assert.equal(outcome.status, 'published');
    assert.equal(outcome.videoId, 'vid123');
    assert.equal(store.findExistingPublish(fight.id).videoId, 'vid123');
    assert.equal(store.read().cursor.lastPublishedOrderIndex, 1);
    assert.equal(store.read().jobs[fight.id].status, 'published');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pipeline: a dry-run tick on the real catalogue prepares nothing and uploads nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-pipe-tick-'));
  try {
    const store = createStore({ filePath: join(dir, 'ops.json') });
    const report = await runTick({
      catalogue, store, mediaRoot: dir, outputRoot: dir,
      now: new Date('2026-12-24T20:30:00Z'), dryRun: true,
    });
    assert.equal(report.prepared, null);
    assert.equal(report.published.length, 0);
    assert.ok(report.skipped.length >= 1);
    assert.match(report.skipped[0].reason, /blocked|no fight/);
    assert.equal(report.queue.total, 33);
    assert.equal(report.queue.ready, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// YouTube client: secret hygiene
// ---------------------------------------------------------------------------

test('youtube: redact strips access tokens, refresh tokens and client secrets', () => {
  const dirty = 'failed: access_token=ya29.abcdef123456 refresh_token=1//0gXYZ client_secret=GOCSPX-secret';
  const clean = redact(dirty);
  assert.ok(!clean.includes('ya29.abcdef123456'));
  assert.ok(!clean.includes('1//0gXYZ'));
  assert.ok(!clean.includes('GOCSPX-secret'));
  assert.match(clean, /\[REDACTED/);
});

test('youtube: scopes are limited to upload, channel read and analytics read', () => {
  assert.deepEqual([...YOUTUBE_SCOPES].sort(), [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ]);
  // No scope that would grant account-wide access.
  assert.ok(!YOUTUBE_SCOPES.some((s) => s.endsWith('/auth/youtube')));
  assert.ok(!YOUTUBE_SCOPES.some((s) => s.includes('drive') || s.includes('gmail')));
});

test('youtube: the consent URL uses PKCE, offline access and the required state', () => {
  const pkce = createPkcePair();
  assert.equal(pkce.method, 'S256');
  assert.ok(pkce.verifier.length > 40);
  const url = new URL(buildConsentUrl({
    clientId: 'client.apps.googleusercontent.com',
    redirectUri: 'https://example.com/callback',
    state: 'state-123',
    pkce,
  }));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('state'), 'state-123');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.ok(url.searchParams.get('scope').includes('youtube.upload'));
  assert.throws(() => buildConsentUrl({ clientId: 'x', redirectUri: 'y', state: '', pkce }), /state is required/);
});
