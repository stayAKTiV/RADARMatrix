/**
 * Chronological fight queue for the Naruto Shippuden Shorts channel.
 *
 * The queue is the operational heart of the channel: it decides which fight is
 * next, refuses to skip ahead, refuses duplicates, and applies bounded retries.
 *
 * Ordering rules (absolute, from the editorial brief):
 *   - Episode order, starting at episode 1.
 *   - Never jump ahead to a later, more popular fight.
 *   - An earlier unresolved fight blocks everything after it.
 *   - A fight that has already been published is never selected again.
 *
 * The queue does not decide rights or verification — it delegates those to
 * rights.mjs and the catalogue's own verification fields, and it treats any
 * non-cleared fight as a blocker rather than a skip.
 */

import { isRenderable, explainBlock } from './rights.mjs';

export const MAX_ATTEMPTS = 3;

/** Sort fights into canonical episode order without mutating the input. */
export function orderFights(fights) {
  if (!Array.isArray(fights)) return [];
  return [...fights].sort((a, b) => {
    if (a.canonicalOrderIndex !== b.canonicalOrderIndex) {
      return a.canonicalOrderIndex - b.canonicalOrderIndex;
    }
    return a.episodeStart - b.episodeStart;
  });
}

/**
 * Classify every fight in the archive relative to the current cursor.
 * Returns a full picture the dashboard and the worker both use, so there is one
 * source of truth for "what is next" and "what is blocking".
 */
export function buildQueue(fights, { cursor = 0, store = null, now = new Date() } = {}) {
  const ordered = orderFights(fights);
  const entries = ordered.map((fight) => {
    const published = store?.findExistingPublish(fight.id) || null;
    const job = store?.read().jobs[fight.id] || null;
    const renderable = isRenderable(fight, { now });
    const behindCursor = fight.canonicalOrderIndex <= cursor;

    let state;
    if (published) state = 'published';
    else if (behindCursor) state = 'behind_cursor';
    else if (job?.status === 'failed' && (job.attempts || 0) >= MAX_ATTEMPTS) state = 'exhausted';
    else if (job?.status === 'awaiting_approval') state = 'awaiting_approval';
    else if (job?.status === 'approved') state = 'approved';
    else if (renderable) state = 'ready';
    else if (fight.verificationStatus !== 'verified') state = 'blocked_verification';
    else state = 'blocked_rights';

    return {
      id: fight.id,
      canonicalOrderIndex: fight.canonicalOrderIndex,
      episodeStart: fight.episodeStart,
      episodeEnd: fight.episodeEnd,
      arc: fight.arc,
      fightLabel: fight.fightLabel,
      canonClassification: fight.canonClassification,
      verificationStatus: fight.verificationStatus,
      rightsStatus: fight.rights?.status ?? 'unknown',
      state,
      attempts: job?.attempts || 0,
      blockReason: state.startsWith('blocked') || state === 'exhausted' ? explainBlock(fight, null, { now }) : null,
      publishedVideoId: published?.videoId || null,
    };
  });

  const ahead = entries.filter((entry) => entry.canonicalOrderIndex > cursor);
  const next = ahead.find((entry) => entry.state === 'ready') || null;
  // The first entry ahead of the cursor that is not ready is the blocker.
  const blocker = ahead.find((entry) => entry.state !== 'ready' && entry.state !== 'published') || null;

  return {
    cursor,
    total: entries.length,
    entries,
    next,
    blocker,
    readyCount: entries.filter((e) => e.state === 'ready').length,
    publishedCount: entries.filter((e) => e.state === 'published').length,
    blockedCount: entries.filter((e) => e.state.startsWith('blocked') || e.state === 'exhausted').length,
    awaitingApprovalCount: entries.filter((e) => e.state === 'awaiting_approval').length,
  };
}

/**
 * The single next fight to process, or null.
 *
 * Returns null when the next chronological fight is not ready — it does NOT
 * skip ahead to a later ready fight. That is the editorial rule, enforced in
 * code rather than in a comment.
 */
export function selectNextFight(fights, { cursor = 0, store = null, now = new Date() } = {}) {
  const queue = buildQueue(fights, { cursor, store, now });
  if (!queue.next) return null;
  // If a blocker sits before the next ready fight, refuse to jump it.
  if (queue.blocker && queue.blocker.canonicalOrderIndex < queue.next.canonicalOrderIndex) {
    return null;
  }
  return queue.next;
}

/** Whether a failed job may be retried. */
export function canRetry(job) {
  if (!job) return true;
  if (job.status === 'published') return false;
  return (job.attempts || 0) < MAX_ATTEMPTS;
}

/** Exponential backoff in milliseconds for a given attempt count. */
export function retryDelayMs(attempts) {
  const base = 60_000; // 1 minute
  return Math.min(base * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
}

/** Whether a job is due for a retry at `now`. */
export function isRetryDue(job, now = new Date()) {
  if (!canRetry(job)) return false;
  if (job.status !== 'failed') return false;
  const last = job.lastAttemptAt ? new Date(job.lastAttemptAt).getTime() : 0;
  return now.getTime() - last >= retryDelayMs(job.attempts || 1);
}
