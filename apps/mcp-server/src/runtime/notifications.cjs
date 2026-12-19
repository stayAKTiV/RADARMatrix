'use strict';

/**
 * RADARMatrix Notifications — founder communication (§16)
 *
 * A unified, persistent notification store for founder-relevant events:
 * approvals required, blocked tasks, completed milestones, failures,
 * security events and connector availability changes.
 *
 * Design rules (deliberate, do not relax):
 *   1. PERSISTENT. Notifications are stored durably (atomic writes) so the
 *      founder does not lose important updates between sessions.
 *   2. PRIORITY AND BATCHING. Every notification carries a priority (P0-P4,
 *      aligned with the agent loop). Preferences control the minimum
 *      priority surfaced and whether notifications batch. Routine internal
 *      activity is never allowed to flood the founder: the default surface
 *      threshold is P2 and below.
 *   3. HONEST CHANNELS. Only the in-app notification centre is implemented.
 *      Email, messaging and webhook channels are reported NOT_CONFIGURED —
 *      never claimed as delivered.
 *   4. NO FABRICATION. Notifications record real events with provenance;
 *      nothing is generated to simulate activity.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');

const PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4'];

const DEFAULT_PREFERENCES = {
  minPriority: 'P2', // surface P0-P2 by default; P3/P4 stay in the centre unseen
  batching: true,
  channels: { in_app: true, email: false, messaging: false, webhook: false },
};

const NOTIFICATION_TYPES = [
  'approval_required',
  'task_blocked',
  'task_completed',
  'task_failed',
  'task_retry_scheduled',
  'security_event',
  'connector_unavailable',
  'project_decision',
  'research_opportunity',
  'system_event',
];

class NotificationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'NotificationError';
    this.code = code;
    Object.assign(this, details);
  }
}

function priorityRank(priority) {
  const index = PRIORITIES.indexOf(priority);
  if (index === -1) throw new NotificationError('INVALID_PRIORITY', `Unknown priority: ${priority}`);
  return index;
}

function createNotificationStore({ filePath, preferences = {}, now = () => new Date() } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    throw new NotificationError('INVALID_PATH', 'A notification filePath is required');
  }
  const path = resolve(filePath);
  const prefs = { ...DEFAULT_PREFERENCES, ...preferences, channels: { ...DEFAULT_PREFERENCES.channels, ...(preferences.channels || {}) } };

  function load() {
    if (!existsSync(path)) return { notifications: [], preferences: prefs };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || !Array.isArray(parsed.notifications)) {
      throw new NotificationError('CORRUPT_STORE', `Notification store is malformed: ${path}`);
    }
    return parsed;
  }

  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  return {
    filePath: path,

    /** Emit a real event notification. Returns the stored record. */
    emit(type, { priority = 'P2', title, body = '', relatedTaskId = null, provenance = null } = {}) {
      if (!NOTIFICATION_TYPES.includes(type)) {
        throw new NotificationError('INVALID_TYPE', `Unknown notification type: ${type}`, { type });
      }
      priorityRank(priority);
      if (!title || typeof title !== 'string') {
        throw new NotificationError('INVALID_TITLE', 'A notification title is required');
      }
      const record = {
        id: `note_${randomUUID()}`,
        type,
        priority,
        title,
        body: String(body || ''),
        relatedTaskId,
        provenance,
        read: false,
        createdAt: now().toISOString(),
      };
      const state = load();
      state.notifications.push(record);
      persist(state);
      return { ...record };
    },

    /**
     * List notifications. minPriority filters by the founder's surface
     * threshold unless explicitly overridden; unreadOnly filters unread.
     * Newest first.
     */
    list({ minPriority = null, unreadOnly = false, limit = null } = {}) {
      const state = load();
      const threshold = minPriority || state.preferences.minPriority || DEFAULT_PREFERENCES.minPriority;
      const thresholdRank = priorityRank(threshold);
      let notes = state.notifications
        .filter((n) => priorityRank(n.priority) <= thresholdRank)
        .filter((n) => !unreadOnly || !n.read)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (limit) notes = notes.slice(0, limit);
      return notes.map((n) => ({ ...n }));
    },

    /** All notifications regardless of priority (the full centre). */
    listAll({ unreadOnly = false } = {}) {
      const state = load();
      return state.notifications
        .filter((n) => !unreadOnly || !n.read)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((n) => ({ ...n }));
    },

    markRead(id) {
      const state = load();
      const note = state.notifications.find((n) => n.id === id);
      if (!note) throw new NotificationError('NOTIFICATION_NOT_FOUND', `No notification: ${id}`, { id });
      note.read = true;
      note.readAt = now().toISOString();
      persist(state);
      return { ...note };
    },

    markAllRead() {
      const state = load();
      const timestamp = now().toISOString();
      let count = 0;
      for (const note of state.notifications) {
        if (!note.read) { note.read = true; note.readAt = timestamp; count += 1; }
      }
      persist(state);
      return { marked: count };
    },

    getPreferences() {
      return { ...load().preferences };
    },

    /** Update founder notification preferences. Validated, never invented. */
    updatePreferences(patch = {}) {
      const state = load();
      const next = { ...state.preferences };
      if (patch.minPriority !== undefined) {
        priorityRank(patch.minPriority);
        next.minPriority = patch.minPriority;
      }
      if (patch.batching !== undefined) next.batching = Boolean(patch.batching);
      if (patch.channels) {
        next.channels = { ...next.channels };
        for (const [channel, enabled] of Object.entries(patch.channels)) {
          if (!['in_app', 'email', 'messaging', 'webhook'].includes(channel)) {
            throw new NotificationError('INVALID_CHANNEL', `Unknown channel: ${channel}`);
          }
          // Only in_app can actually be enabled: other channels are honestly
          // not configured and cannot be switched on by preference alone.
          if (channel !== 'in_app' && enabled) {
            throw new NotificationError('CHANNEL_NOT_CONFIGURED', `The ${channel} channel is not configured and cannot be enabled`, { channel });
          }
          next.channels[channel] = channel === 'in_app' ? Boolean(enabled) : false;
        }
      }
      state.preferences = next;
      persist(state);
      return { ...next, channels: { ...next.channels } };
    },

    /** Channel delivery states — honest about what is actually configured. */
    channelStates() {
      const prefs = load().preferences;
      return [
        { channel: 'in_app', configured: true, enabled: prefs.channels.in_app === true, note: 'Notification centre in the control centre.' },
        { channel: 'email', configured: false, enabled: false, note: 'Not configured: no email provider is connected.' },
        { channel: 'messaging', configured: false, enabled: false, note: 'Not configured: no messaging integration is connected.' },
        { channel: 'webhook', configured: false, enabled: false, note: 'Not configured: no webhook endpoint is registered.' },
      ];
    },

    summary() {
      const all = load().notifications;
      const unread = all.filter((n) => !n.read);
      const byPriority = {};
      for (const note of all) byPriority[note.priority] = (byPriority[note.priority] || 0) + 1;
      return { total: all.length, unread: unread.length, byPriority };
    },
  };
}

module.exports = {
  NotificationError,
  PRIORITIES,
  NOTIFICATION_TYPES,
  DEFAULT_PREFERENCES,
  createNotificationStore,
  priorityRank,
};
