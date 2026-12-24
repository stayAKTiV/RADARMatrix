/**
 * Durable operations store for the Naruto Shippuden Shorts channel.
 *
 * Persistence is a single JSON document written atomically (write temp file →
 * fsync → rename) so a crash mid-write can never leave a half-written ledger.
 * That is enough for a single-founder control plane; it is deliberately not a
 * database, and the shape is flat so it can be migrated to Postgres later
 * without changing callers.
 *
 * What is stored:
 *   - jobs:      one record per fight per render attempt (status, retries, errors)
 *   - clips:     rendered artefacts with QC results and approval state
 *   - publishes: one record per upload attempt, keyed by fight id (dedupe)
 *   - analytics: periodic snapshots per published video
 *   - cursor:    the chronological position of the queue
 *
 * Nothing secret is ever written here. OAuth tokens live in the secrets system,
 * never in this file.
 */

import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const JOB_STATUSES = Object.freeze([
  'queued',
  'blocked_rights',
  'blocked_verification',
  'rendering',
  'rendered',
  'qc_failed',
  'awaiting_approval',
  'approved',
  'uploading',
  'published',
  'failed',
  'skipped_duplicate',
]);

const EMPTY_STATE = () => ({
  schemaVersion: 1,
  channelId: 'naruto-shippuden-fights',
  updatedAt: null,
  cursor: { lastPublishedOrderIndex: 0, lastPublishedFightId: null },
  jobs: {},
  clips: {},
  publishes: {},
  analytics: {},
  // The YouTube channel this engine is authorised to publish to. Written only
  // by an explicit identity check (scripts/record-youtube-channel.mjs), never
  // inferred. `scopesVerified` stays false until the granted scopes have been
  // read back from Google; a channel identity alone does not prove upload scope.
  youtube: {
    channelId: null,
    channelTitle: null,
    channelUrl: null,
    handle: null,
    subscribers: null,
    publicVideos: null,
    totalViews: null,
    identityVerified: false,
    identityVerifiedAt: null,
    identityVerifiedBy: null,
    identitySource: null,
    scopesVerified: false,
    scopes: null,
    scopesVerifiedAt: null,
  },
  counters: { renderAttempts: 0, uploadAttempts: 0, failures: 0 },
});

function atomicWrite(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, filePath);
}

export function createStore({ filePath }) {
  const absolute = resolve(filePath);

  function read() {
    if (!existsSync(absolute)) return EMPTY_STATE();
    try {
      const parsed = JSON.parse(readFileSync(absolute, 'utf8'));
      // Merge onto the empty shape so an older file missing new keys still works.
      return { ...EMPTY_STATE(), ...parsed, counters: { ...EMPTY_STATE().counters, ...(parsed.counters || {}) } };
    } catch (error) {
      // A corrupt ledger must not silently reset to empty and re-publish
      // everything. Surface it so an operator decides.
      throw new Error(`operations store is unreadable at ${absolute}: ${error.message}`);
    }
  }

  function write(state) {
    const next = { ...state, updatedAt: new Date().toISOString() };
    atomicWrite(absolute, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  function mutate(fn) {
    const state = read();
    const result = fn(state);
    write(state);
    return result;
  }

  return {
    path: absolute,
    read,
    write,
    mutate,

    /** Create or replace the job record for a fight. */
    upsertJob(fightId, patch) {
      return mutate((state) => {
        const existing = state.jobs[fightId] || {
          fightId,
          status: 'queued',
          attempts: 0,
          createdAt: new Date().toISOString(),
          errors: [],
        };
        const next = { ...existing, ...patch, fightId, updatedAt: new Date().toISOString() };
        if (patch?.error) {
          next.errors = [...(existing.errors || []), { at: new Date().toISOString(), message: String(patch.error) }].slice(-20);
          delete next.error;
        }
        state.jobs[fightId] = next;
        return next;
      });
    },

    /** Record a render attempt; increments the attempt counter. */
    recordRenderAttempt(fightId) {
      return mutate((state) => {
        state.counters.renderAttempts += 1;
        const job = state.jobs[fightId] || { fightId, status: 'queued', attempts: 0, errors: [] };
        job.attempts = (job.attempts || 0) + 1;
        job.lastAttemptAt = new Date().toISOString();
        state.jobs[fightId] = job;
        return job.attempts;
      });
    },

    /** Store a rendered clip keyed by fight id. */
    saveClip(fightId, clip) {
      return mutate((state) => {
        state.clips[fightId] = { ...clip, fightId, savedAt: new Date().toISOString() };
        return state.clips[fightId];
      });
    },

    getClip(fightId) {
      return read().clips[fightId] || null;
    },

    /**
     * Duplicate-upload prevention. A fight is considered already published if a
     * publish record exists with a video id, regardless of later status changes.
     */
    findExistingPublish(fightId) {
      const state = read();
      const record = state.publishes[fightId];
      if (!record) return null;
      if (record.videoId) return record;
      return null;
    },

    /** Record an upload attempt. */
    recordPublish(fightId, record) {
      return mutate((state) => {
        state.counters.uploadAttempts += 1;
        const existing = state.publishes[fightId] || { fightId, attempts: 0 };
        state.publishes[fightId] = {
          ...existing,
          ...record,
          fightId,
          attempts: (existing.attempts || 0) + 1,
          updatedAt: new Date().toISOString(),
        };
        return state.publishes[fightId];
      });
    },

    /** Advance the chronological cursor after a successful publish. */
    advanceCursor(orderIndex, fightId) {
      return mutate((state) => {
        if (orderIndex > (state.cursor.lastPublishedOrderIndex || 0)) {
          state.cursor = { lastPublishedOrderIndex: orderIndex, lastPublishedFightId: fightId };
        }
        return state.cursor;
      });
    },

    /** Append an analytics snapshot for a published video. */
    recordAnalytics(videoId, snapshot) {
      return mutate((state) => {
        const series = state.analytics[videoId] || [];
        series.push({ ...snapshot, capturedAt: new Date().toISOString() });
        state.analytics[videoId] = series.slice(-90);
        return state.analytics[videoId];
      });
    },

    /** Count publishes whose publishedAt falls on a given local date (YYYY-MM-DD). */
    countPublishedOn(localDate) {
      const state = read();
      return Object.values(state.publishes).filter(
        (record) => record.status === 'published' && record.localDate === localDate
      ).length;
    },

    /** The recorded YouTube channel identity, or null when none is recorded. */
    getChannelIdentity() {
      const state = read();
      return state.youtube?.channelId ? state.youtube : null;
    },

    /**
     * Record the verified YouTube channel identity.
     *
     * Only identity fields are accepted here. Scopes are recorded separately by
     * recordScopeVerification so an identity check can never imply that the
     * upload scope was confirmed.
     */
    recordChannelIdentity(identity) {
      return mutate((state) => {
        const existing = state.youtube || {};
        state.youtube = {
          ...existing,
          channelId: identity.channelId,
          channelTitle: identity.channelTitle ?? null,
          channelUrl: identity.channelUrl ?? null,
          handle: identity.handle ?? null,
          subscribers: identity.subscribers ?? null,
          publicVideos: identity.publicVideos ?? null,
          totalViews: identity.totalViews ?? null,
          identityVerified: true,
          identityVerifiedAt: identity.verifiedAt || new Date().toISOString(),
          identityVerifiedBy: identity.verifiedBy || null,
          identitySource: identity.source || null,
        };
        return state.youtube;
      });
    },

    /** Record the result of reading the granted OAuth scopes back from Google. */
    recordScopeVerification({ scopes, verifiedAt = new Date().toISOString() }) {
      return mutate((state) => {
        const existing = state.youtube || {};
        const list = Array.isArray(scopes) ? scopes : [];
        state.youtube = {
          ...existing,
          scopes: list,
          scopesVerified: true,
          scopesVerifiedAt: verifiedAt,
        };
        return state.youtube;
      });
    },

    /** Aggregate view for the dashboard. */
    summary() {
      const state = read();
      const jobs = Object.values(state.jobs);
      const publishes = Object.values(state.publishes);
      return {
        cursor: state.cursor,
        counters: state.counters,
        jobCounts: jobs.reduce((acc, job) => {
          acc[job.status] = (acc[job.status] || 0) + 1;
          return acc;
        }, {}),
        publishedCount: publishes.filter((p) => p.status === 'published').length,
        failedCount: jobs.filter((j) => j.status === 'failed').length,
        awaitingApproval: jobs.filter((j) => j.status === 'awaiting_approval').length,
        youtube: state.youtube || null,
        updatedAt: state.updatedAt,
      };
    },
  };
}
