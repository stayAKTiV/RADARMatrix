/**
 * Naruto Shippuden Shorts — read-only operations surface.
 *
 * Extracted from server.mjs so the Shorts surface is one reviewable unit.
 * Every route here is GET-only and read-only: it never mutates the ledger and
 * never triggers a render or an upload. The caller (server.mjs) has already
 * enforced the founder Cloudflare Access guard before dispatching here.
 *
 * Honesty rules, same as the rest of the API:
 *   - Nothing is fabricated. A value that has not been measured is reported as
 *     pending/unknown, never as a zero or a guess.
 *   - A ledger that cannot be read is a 503, not an empty state.
 */

import { existsSync, readFileSync } from 'node:fs';
import { validateCatalogue as validateNarutoFightCatalogue } from '../naruto-fight-archive/src/archive.mjs';
import { buildQueue, selectNextFight } from '../naruto-fight-archive/src/queue.mjs';
import { createStore } from '../naruto-fight-archive/src/store.mjs';
import { describeSchedule, toLagos } from '../naruto-fight-archive/src/schedule.mjs';
import { rightsBlockers } from '../naruto-fight-archive/src/rights.mjs';
import { buildCaption } from '../naruto-fight-archive/src/pipeline.mjs';

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Handle one Shorts route.
 *
 * Returns true when the request was handled (a response has been sent), false
 * when the path is not a Shorts route so the caller can continue routing.
 */
export function handleShortsRoute({ request, response, url, sendJson, archivePath, storePath }) {
  if (request.method !== 'GET') return false;
  const { pathname } = url;
  if (!pathname.startsWith('/api/shorts/')) return false;

  // ---------------------------------------------------------------------
  // GET /api/shorts/ops — the dashboard payload.
  // ---------------------------------------------------------------------
  if (pathname === '/api/shorts/ops') {
    if (!existsSync(archivePath)) {
      sendJson(request, response, 503, { success: false, error: { code: 'NARUTO_ARCHIVE_UNAVAILABLE', message: 'Naruto Shippuden fight archive is not present on this service version.' } });
      return true;
    }
    const archive = readJsonFile(archivePath);
    const validationErrors = validateNarutoFightCatalogue(archive);
    if (validationErrors.length) {
      sendJson(request, response, 503, { success: false, error: { code: 'NARUTO_ARCHIVE_INVALID', message: 'Fight archive failed validation.', details: validationErrors } });
      return true;
    }

    const store = createStore({ filePath: storePath });
    let ledger;
    try {
      ledger = store.summary();
    } catch (error) {
      sendJson(request, response, 503, { success: false, error: { code: 'SHORTS_LEDGER_UNREADABLE', message: error.message } });
      return true;
    }

    const cursor = ledger.cursor.lastPublishedOrderIndex || 0;
    const queue = buildQueue(archive.fights, { cursor, store });
    const next = selectNextFight(archive.fights, { cursor, store });
    const lagos = toLagos(new Date());

    // Rights posture across the whole archive, so the dashboard can state
    // plainly how much of the catalogue is actually publishable.
    const rightsPosture = archive.fights.reduce((acc, fight) => {
      const status = fight.rights?.status ?? 'unknown';
      acc[status] = (acc[status] || 0) + 1;
      return acc;
    }, {});
    const clearedCount = archive.fights.filter((fight) => rightsBlockers(fight.rights).length === 0).length;

    const currentFight = archive.fights.find((fight) => fight.canonicalOrderIndex === cursor + 1) || null;

    sendJson(request, response, 200, {
      success: true,
      data: {
        channel: {
          id: archive.channelProfile.id,
          series: archive.channelProfile.series,
          status: archive.channelProfile.status,
          timezone: archive.channelProfile.timezone,
          publishingEnabled: false,
          publicUploadsEnabled: false,
        },
        youtube: (() => {
          // The channel identity is read from the ledger, where it is written
          // only by an explicit identity check. Nothing here is inferred: an
          // unrecorded channel is reported as pending, and the upload scope is
          // reported as unverified until the granted scopes have been read back
          // from Google.
          const identity = ledger.youtube || null;
          const connected = Boolean(identity?.channelId && identity?.identityVerified);
          return {
            connectionStatus: connected ? 'connected' : 'pending_authorisation',
            channelId: identity?.channelId ?? null,
            channelTitle: identity?.channelTitle ?? null,
            channelUrl: identity?.channelUrl ?? null,
            handle: identity?.handle ?? null,
            subscribers: identity?.subscribers ?? null,
            publicVideos: identity?.publicVideos ?? null,
            totalViews: identity?.totalViews ?? null,
            identityVerified: Boolean(identity?.identityVerified),
            identityVerifiedAt: identity?.identityVerifiedAt ?? null,
            identityVerifiedBy: identity?.identityVerifiedBy ?? null,
            identitySource: identity?.identitySource ?? null,
            uploadScopeVerified: Boolean(identity?.scopesVerified),
            scopesVerified: Boolean(identity?.scopesVerified),
            scopes: identity?.scopes ?? null,
            scopesVerifiedAt: identity?.scopesVerifiedAt ?? null,
          };
        })(),
        schedule: describeSchedule(),
        today: { lagosDate: lagos.date, lagosTime: lagos.time, publishedToday: store.countPublishedOn(lagos.date) },
        current: currentFight
          ? {
              fightId: currentFight.id,
              episode: currentFight.episodeStart,
              arc: currentFight.arc,
              fightLabel: currentFight.fightLabel,
              caption: buildCaption(currentFight),
              canonClassification: currentFight.canonClassification,
              verificationStatus: currentFight.verificationStatus,
              rightsStatus: currentFight.rights?.status ?? 'unknown',
            }
          : null,
        queue: {
          total: queue.total,
          ready: queue.readyCount,
          published: queue.publishedCount,
          blocked: queue.blockedCount,
          awaitingApproval: queue.awaitingApprovalCount,
          next: queue.next,
          blocker: queue.blocker,
          entries: queue.entries,
        },
        rights: { posture: rightsPosture, clearedCount, total: archive.fights.length },
        ledger,
      },
    });
    return true;
  }

  // ---------------------------------------------------------------------
  // GET /api/shorts/publishes — publishing history.
  // ---------------------------------------------------------------------
  if (pathname === '/api/shorts/publishes') {
    const store = createStore({ filePath: storePath });
    let state;
    try {
      state = store.read();
    } catch (error) {
      sendJson(request, response, 503, { success: false, error: { code: 'SHORTS_LEDGER_UNREADABLE', message: error.message } });
      return true;
    }
    const publishes = Object.values(state.publishes).sort((a, b) =>
      String(b.publishedAt || b.updatedAt || '').localeCompare(String(a.publishedAt || a.updatedAt || ''))
    );
    sendJson(request, response, 200, {
      success: true,
      data: {
        count: publishes.length,
        published: publishes.filter((record) => record.status === 'published').length,
        failed: publishes.filter((record) => record.status === 'failed').length,
        publishes,
      },
    });
    return true;
  }

  // ---------------------------------------------------------------------
  // GET /api/shorts/analytics — collected analytics snapshots.
  // ---------------------------------------------------------------------
  if (pathname === '/api/shorts/analytics') {
    const store = createStore({ filePath: storePath });
    let state;
    try {
      state = store.read();
    } catch (error) {
      sendJson(request, response, 503, { success: false, error: { code: 'SHORTS_LEDGER_UNREADABLE', message: error.message } });
      return true;
    }
    const series = state.analytics || {};
    const latest = Object.entries(series).map(([videoId, snapshots]) => ({
      videoId,
      latest: Array.isArray(snapshots) && snapshots.length ? snapshots[snapshots.length - 1] : null,
      samples: Array.isArray(snapshots) ? snapshots.length : 0,
    }));
    const totals = latest.reduce(
      (acc, item) => {
        const metrics = item.latest?.metrics || {};
        acc.views += Number(metrics.views || 0);
        acc.likes += Number(metrics.likes || 0);
        acc.comments += Number(metrics.comments || 0);
        acc.shares += Number(metrics.shares || 0);
        return acc;
      },
      { views: 0, likes: 0, comments: 0, shares: 0 }
    );
    sendJson(request, response, 200, {
      success: true,
      data: {
        // Empty until the channel is authorised and analytics are collected.
        collected: latest.length > 0,
        videoCount: latest.length,
        totals,
        videos: latest,
      },
    });
    return true;
  }

  return false;
}
