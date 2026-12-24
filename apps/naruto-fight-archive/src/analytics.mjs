/**
 * Analytics collection for published Shorts.
 *
 * Pulls channel and per-video metrics from the YouTube Analytics API and stores
 * them as time series in the operations store. Nothing is estimated: if the API
 * does not answer, the snapshot records the failure rather than a zero.
 */

import { toLagos } from './schedule.mjs';

/** YYYY-MM-DD for a Lagos-local date, offset by `daysAgo`. */
export function lagosDateOffset(daysAgo = 0, now = new Date()) {
  const shifted = new Date(now.getTime() - daysAgo * 86_400_000);
  return toLagos(shifted).date;
}

/**
 * Collect a channel-level snapshot for the last `days` days.
 * Returns the raw report plus a normalised summary.
 */
export async function collectChannelAnalytics({ client, days = 28, now = new Date() }) {
  const startDate = lagosDateOffset(days, now);
  const endDate = lagosDateOffset(0, now);
  const report = await client.getAnalytics({
    startDate,
    endDate,
    metrics: 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained,subscribersLost',
  });
  const headers = report.columnHeaders?.map((header) => header.name) ?? [];
  const row = report.rows?.[0] ?? [];
  const summary = Object.fromEntries(headers.map((name, index) => [name, row[index] ?? 0]));
  return { startDate, endDate, summary, raw: report };
}

/**
 * Collect per-video metrics for a set of published video ids.
 * The Analytics API filters by video id, so this is one call per video; the
 * caller decides how many to refresh per tick.
 */
export async function collectVideoAnalytics({ client, videoIds, days = 28, now = new Date() }) {
  const startDate = lagosDateOffset(days, now);
  const endDate = lagosDateOffset(0, now);
  const results = [];
  for (const videoId of videoIds) {
    try {
      const report = await client.getAnalytics({
        startDate,
        endDate,
        metrics: 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares',
        filters: `video==${videoId}`,
      });
      const headers = report.columnHeaders?.map((header) => header.name) ?? [];
      const row = report.rows?.[0] ?? [];
      results.push({
        videoId,
        ok: true,
        metrics: Object.fromEntries(headers.map((name, index) => [name, row[index] ?? 0])),
      });
    } catch (error) {
      results.push({ videoId, ok: false, error: error.message });
    }
  }
  return { startDate, endDate, results };
}

/**
 * Refresh analytics for every published video and persist the snapshots.
 * Returns a summary the dashboard can render directly.
 */
export async function refreshAnalytics({ client, store, days = 28, now = new Date(), limit = 25 }) {
  const state = store.read();
  const published = Object.values(state.publishes).filter((record) => record.status === 'published' && record.videoId);
  const videoIds = published.slice(-limit).map((record) => record.videoId);

  const channel = await collectChannelAnalytics({ client, days, now });
  const videos = videoIds.length ? await collectVideoAnalytics({ client, videoIds, days, now }) : { results: [] };

  for (const result of videos.results) {
    if (result.ok) store.recordAnalytics(result.videoId, { window: { days, ...channel }, metrics: result.metrics });
  }

  const totals = videos.results.reduce(
    (acc, result) => {
      if (!result.ok) return acc;
      acc.views += Number(result.metrics.views || 0);
      acc.likes += Number(result.metrics.likes || 0);
      acc.comments += Number(result.metrics.comments || 0);
      acc.shares += Number(result.metrics.shares || 0);
      return acc;
    },
    { views: 0, likes: 0, comments: 0, shares: 0 }
  );

  return {
    capturedAt: new Date().toISOString(),
    window: { startDate: channel.startDate, endDate: channel.endDate, days },
    channel: channel.summary,
    videos: videos.results,
    totals,
    videoCount: videoIds.length,
  };
}
