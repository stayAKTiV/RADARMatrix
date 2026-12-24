/**
 * The clipping and publishing pipeline.
 *
 * This is the orchestrator that turns a catalogue entry into a published Short,
 * or into a recorded, explained block. It implements the brief's workflow in
 * order, and every gate is a hard stop rather than a warning:
 *
 *   1. identify the next fight in chronological order
 *   2. verify the episode and fight reference
 *   3. confirm the source media is lawfully available for the intended use
 *   4. identify the fight's scene boundaries
 *   5. extract a vertical segment
 *   6. produce a 9:16 Short
 *   7. captions and sound treatment where permitted
 *   8. generate title and description
 *   9. run video and audio quality checks
 *  10. submit for approval
 *  11. upload via the authorised connection
 *  12. record video id, url and status
 *  13. monitor performance and record analytics
 *
 * Steps 1–9 run without human input. Step 10 is a human gate. Step 11 requires
 * that gate to have passed. Nothing here can be talked into skipping a gate.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { selectNextFight, buildQueue, canRetry } from './queue.mjs';
import { isRenderable, isPublishable, explainBlock, rightsBlockers } from './rights.mjs';
import { renderShort, qualityControl, SHORT_SPEC } from './render.mjs';
import { publishableNow, toLagos } from './schedule.mjs';

/**
 * The channel's caption format.
 *
 *   Shipudden 1| Naruto 対 Sasuke
 *
 * i.e. the season/episode label, a pipe, the first ninja, the Japanese word for
 * "versus", then the second ninja. The label spelling ("Shipudden") and the
 * versus word are constants so the whole channel can be re-branded in one place.
 */
export const CAPTION_LABEL = 'Shipudden';
export const CAPTION_VERSUS_JA = '対';

/**
 * Build the Short's caption from a fight record.
 *
 * The episode number is the fight's first episode. Combatants are used in the
 * order the catalogue records them, so the caption is deterministic and never
 * reorders a fight to sound better.
 */
export function buildCaption(fight) {
  const [first, second] = fight.combatants;
  return `${CAPTION_LABEL} ${fight.episodeStart}| ${first} ${CAPTION_VERSUS_JA} ${second}`;
}

/**
 * Generate an original title and description.
 *
 * Titles are descriptive and honest: they name the combatants and the episode,
 * and never claim something the clip does not show. No clickbait, no invented
 * stakes, no "you won't believe".
 */
export function buildMetadata(fight) {
  const combatants = fight.combatants.join(' vs ');
  const episodeLabel =
    fight.episodeStart === fight.episodeEnd
      ? `Episode ${fight.episodeStart}`
      : `Episodes ${fight.episodeStart}–${fight.episodeEnd}`;

  const caption = buildCaption(fight);
  const title = caption;

  const canonLabel = {
    'manga-canon-adaptation': 'Manga canon',
    'mixed-canon-filler': 'Mixed canon / anime-original',
    'anime-only-filler': 'Anime original',
    uncertain: 'Canon classification pending',
  }[fight.canonClassification] ?? 'Canon classification pending';

  const description = [
    `${combatants} — ${fight.arc}, ${episodeLabel}.`,
    '',
    fight.synopsis,
    '',
    `Canon: ${canonLabel}.`,
    'Fight scenes only. Naruto Shippuden is the property of its rights holders; this clip is published only where the required permissions are in place.',
  ].join('\n');

  return {
    caption,
    title: title.slice(0, 100),
    description: description.slice(0, 5000),
    tags: ['Naruto Shippuden', 'fight scene', ...fight.combatants].slice(0, 15),
  };
}

/**
 * Run the pre-publication half of the pipeline for one fight.
 *
 * Returns a structured result rather than throwing, so the worker can record
 * every outcome — including blocks — in the job ledger.
 */
export async function prepareClip({
  fight,
  store,
  mediaRoot,
  outputRoot,
  now = new Date(),
  render = renderShort,
  qc = qualityControl,
}) {
  const result = { fightId: fight?.id ?? null, steps: [], status: null, clip: null, blockReason: null };
  const step = (id, ok, detail) => result.steps.push({ id, ok, detail });

  if (!fight) {
    result.status = 'no_fight';
    step('identify_next_fight', false, 'no fight is eligible to process');
    return result;
  }

  step('identify_next_fight', true, `${fight.id} (order ${fight.canonicalOrderIndex}, episode ${fight.episodeStart})`);

  // Step 2 — verification gate.
  if (fight.verificationStatus !== 'verified') {
    result.status = 'blocked_verification';
    result.blockReason = explainBlock(fight, null, { now });
    step('verify_reference', false, result.blockReason);
    store?.upsertJob(fight.id, { status: 'blocked_verification', blockReason: result.blockReason });
    return result;
  }
  step('verify_reference', true, 'episode and fight reference verified');

  // Step 3 — rights gate. This is the copyright production gate.
  const blockers = rightsBlockers(fight.rights, { now });
  if (blockers.length) {
    result.status = 'blocked_rights';
    result.blockReason = blockers.join('; ');
    step('confirm_rights', false, result.blockReason);
    store?.upsertJob(fight.id, { status: 'blocked_rights', blockReason: result.blockReason });
    return result;
  }
  step('confirm_rights', true, `rights ${fight.rights.status}, source ${fight.rights.sourceClass}`);

  // Step 4 — scene boundaries.
  const segment = fight.sceneSegments?.[0];
  if (!segment || !Number.isFinite(segment.startSec) || !Number.isFinite(segment.endSec)) {
    result.status = 'blocked_verification';
    result.blockReason = 'no usable scene boundaries recorded';
    step('scene_boundaries', false, result.blockReason);
    store?.upsertJob(fight.id, { status: 'blocked_verification', blockReason: result.blockReason });
    return result;
  }
  step('scene_boundaries', true, `${segment.startSec}s–${segment.endSec}s`);

  // Step 5/6 — locate the cleared source and render.
  const asset = fight.mediaAssets?.[0];
  if (!asset?.path) {
    result.status = 'blocked_rights';
    result.blockReason = 'no cleared source media path is attached';
    step('source_media', false, result.blockReason);
    store?.upsertJob(fight.id, { status: 'blocked_rights', blockReason: result.blockReason });
    return result;
  }
  const sourcePath = resolve(mediaRoot, asset.path);
  if (!existsSync(sourcePath)) {
    result.status = 'failed';
    result.blockReason = `cleared source media is missing on disk: ${asset.path}`;
    step('source_media', false, result.blockReason);
    store?.upsertJob(fight.id, { status: 'failed', error: result.blockReason });
    return result;
  }
  step('source_media', true, asset.path);

  const outputPath = resolve(outputRoot, `${fight.id}.mp4`);
  store?.recordRenderAttempt(fight.id);
  store?.upsertJob(fight.id, { status: 'rendering' });

  try {
    await render({
      sourcePath,
      outputPath,
      startSec: segment.startSec,
      endSec: segment.endSec,
      captionsPath: segment.captionsPath ? resolve(mediaRoot, segment.captionsPath) : null,
      loop: segment.seamlessLoop === true,
    });
    step('render_vertical', true, outputPath);
  } catch (error) {
    result.status = 'failed';
    result.blockReason = error.message;
    step('render_vertical', false, error.message);
    store?.upsertJob(fight.id, { status: 'failed', error: error.message });
    return result;
  }

  // Step 9 — quality control, measured from the rendered file.
  const qcResult = await qc(outputPath, { expectedDurationSec: segment.endSec - segment.startSec });
  step('quality_control', qcResult.passed, qcResult.passed ? 'all checks passed' : qcResult.checks.filter((c) => !c.passed).map((c) => c.id).join(', '));

  const metadata = buildMetadata(fight);
  step('metadata', true, metadata.title);

  const clip = {
    fightId: fight.id,
    outputPath,
    durationSec: qcResult.info?.durationSec ?? null,
    sizeBytes: qcResult.info?.sizeBytes ?? null,
    qualityControl: { passed: qcResult.passed, checks: qcResult.checks },
    approval: { approved: false, approvedBy: null, approvedAt: null },
    metadata,
    renderedAt: new Date().toISOString(),
  };
  store?.saveClip(fight.id, clip);

  if (!qcResult.passed) {
    result.status = 'qc_failed';
    result.clip = clip;
    store?.upsertJob(fight.id, { status: 'qc_failed', blockReason: 'quality control failed' });
    return result;
  }

  // Step 10 — hand to the human approval gate.
  result.status = 'awaiting_approval';
  result.clip = clip;
  store?.upsertJob(fight.id, { status: 'awaiting_approval' });
  return result;
}

/**
 * Publish an approved clip.
 *
 * Refuses unless: the fight is renderable, the clip passed QC, a named human
 * approved it, and no publish record with a video id already exists.
 */
export async function publishClip({ fight, store, client, privacyStatus = 'private', now = new Date() }) {
  const clip = store.getClip(fight.id);
  if (!clip) return { status: 'no_clip', reason: 'no rendered clip exists for this fight' };

  if (!isPublishable(fight, clip, { now })) {
    return { status: 'blocked', reason: explainBlock(fight, clip, { now }) };
  }

  const existing = store.findExistingPublish(fight.id);
  if (existing) {
    return { status: 'skipped_duplicate', videoId: existing.videoId, reason: 'this fight already has a published video' };
  }

  store.upsertJob(fight.id, { status: 'uploading' });
  try {
    const uploaded = await client.uploadVideo({
      filePath: clip.outputPath,
      title: clip.metadata.title,
      description: clip.metadata.description,
      tags: clip.metadata.tags,
      privacyStatus,
    });
    const lagos = toLagos(now);
    store.recordPublish(fight.id, {
      status: 'published',
      videoId: uploaded.videoId,
      url: uploaded.url,
      privacyStatus: uploaded.privacyStatus,
      uploadStatus: uploaded.uploadStatus,
      localDate: lagos.date,
      slot: lagos.time,
      publishedAt: new Date().toISOString(),
    });
    store.advanceCursor(fight.canonicalOrderIndex, fight.id);
    store.upsertJob(fight.id, { status: 'published' });
    return { status: 'published', ...uploaded };
  } catch (error) {
    store.recordPublish(fight.id, { status: 'failed', error: error.message });
    store.upsertJob(fight.id, { status: 'failed', error: error.message });
    return { status: 'failed', reason: error.message };
  }
}

/**
 * One worker tick: process at most one fight, and publish at most the number of
 * clips the schedule allows.
 *
 * `dryRun` performs every step except the upload, which is how the pipeline is
 * exercised before the channel is authorised.
 */
export async function runTick({
  catalogue,
  store,
  mediaRoot,
  outputRoot,
  client = null,
  now = new Date(),
  dryRun = true,
  maxPublishes = null,
}) {
  const cursor = store.read().cursor.lastPublishedOrderIndex || 0;
  const queue = buildQueue(catalogue.fights, { cursor, store, now });
  const next = selectNextFight(catalogue.fights, { cursor, store, now });

  const report = {
    at: new Date().toISOString(),
    lagos: toLagos(now),
    cursor,
    queue: {
      total: queue.total,
      ready: queue.readyCount,
      published: queue.publishedCount,
      blocked: queue.blockedCount,
      awaitingApproval: queue.awaitingApprovalCount,
      next: queue.next,
      blocker: queue.blocker,
    },
    prepared: null,
    published: [],
    skipped: [],
  };

  if (!next) {
    report.skipped.push({
      reason: queue.blocker
        ? `next chronological fight is blocked: ${queue.blocker.id} — ${queue.blocker.blockReason}`
        : 'no fight is ready to process',
    });
    return report;
  }

  const fight = catalogue.fights.find((item) => item.id === next.id);
  report.prepared = await prepareClip({ fight, store, mediaRoot, outputRoot, now });

  if (dryRun) {
    report.skipped.push({ reason: 'dry run: upload not attempted' });
    return report;
  }
  if (!client) {
    report.skipped.push({ reason: 'no authorised YouTube client is configured' });
    return report;
  }

  // Publish approved clips, bounded by the schedule and the approval gate.
  const lagos = toLagos(now);
  const publishedToday = store.countPublishedOn(lagos.date);
  const approved = Object.values(store.read().clips).filter(
    (clip) => clip.approval?.approved === true && !store.findExistingPublish(clip.fightId)
  );
  const allowance = maxPublishes ?? publishableNow({
    now,
    publishedToday,
    usedSlots: [],
    approvedAvailable: approved.length,
  });

  for (const clip of approved.slice(0, allowance)) {
    const target = catalogue.fights.find((item) => item.id === clip.fightId);
    if (!target) continue;
    const outcome = await publishClip({ fight: target, store, client, now });
    if (outcome.status === 'published') report.published.push(outcome);
    else report.skipped.push({ fightId: clip.fightId, reason: outcome.reason || outcome.status });
  }

  return report;
}
