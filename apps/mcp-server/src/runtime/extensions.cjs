'use strict';

/**
 * RADARMatrix Extension Ecosystem (directive section 9)
 *
 * A controlled extension registry with a permission model and a controlled
 * execution boundary. Extensions move through a governed lifecycle; nothing
 * here executes extension code — installation never implies execution.
 *
 * Design rules (deliberate, do not relax):
 *   1. CONTROLLED LIFECYCLE. DISCOVERED → REVIEWED → INSTALLED → CONFIGURED →
 *      ENABLED ⇄ DISABLED → REMOVED. Illegal transitions are refused.
 *   2. NO ARBITRARY EXECUTION. This module never executes, imports or loads
 *      extension code. Every record is executable: false.
 *   3. PERMISSION REVIEW. Enabling requires a recorded permission review.
 *      High-risk permissions additionally require explicit approval by a
 *      named approver — preparation is not execution.
 *   4. TRUST BOUNDARY. Unverified third-party extensions can be discovered,
 *      reviewed and installed for inspection, but can never be enabled.
 *      They are never represented as trusted.
 *   5. DURABLE. Registry state persists with atomic writes.
 */

const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');

const EXTENSION_LIFECYCLE = ['DISCOVERED', 'REVIEWED', 'INSTALLED', 'CONFIGURED', 'ENABLED', 'DISABLED', 'REMOVED'];

const TRANSITIONS = {
  DISCOVERED: ['REVIEWED'],
  REVIEWED: ['INSTALLED', 'REMOVED'],
  INSTALLED: ['CONFIGURED', 'REMOVED'],
  CONFIGURED: ['ENABLED', 'REMOVED'],
  ENABLED: ['DISABLED', 'REMOVED'],
  DISABLED: ['ENABLED', 'REMOVED'],
  REMOVED: [],
};

const TRUST_LEVELS = ['official', 'internal', 'approved_third_party', 'custom', 'development', 'unverified_third_party'];

/** Controlled permission vocabulary, lowest to highest risk. */
const PERMISSIONS = {
  'knowledge.read': 'low',
  'tasks.read': 'low',
  'browser.page_context': 'medium',
  'tasks.write': 'medium',
  'agents.execute': 'high',
  'connectors.manage': 'high',
};

const HIGH_RISK_PERMISSIONS = Object.entries(PERMISSIONS)
  .filter(([, risk]) => risk === 'high')
  .map(([permission]) => permission);

/** Seed catalogue: discovered extensions, honestly untrusted until reviewed. */
const SEED_EXTENSIONS = [
  {
    id: 'radarmatrix-browser',
    name: 'RADARMatrix Everywhere (browser extension)',
    kind: 'browser_extension',
    origin: 'official',
    trustLevel: 'official',
    requestedPermissions: ['knowledge.read', 'browser.page_context'],
    note: 'Planned WebExtensions client. Source foundation tracked separately; not installed.',
  },
  {
    id: 'radar-laboratory',
    name: 'RADAR Laboratory (self-repository work loop)',
    kind: 'internal_tool',
    origin: 'internal',
    trustLevel: 'internal',
    requestedPermissions: ['knowledge.read', 'tasks.read', 'tasks.write'],
    note: 'Existing laboratory runtime: worktree isolation, task ledger, approval gate.',
  },
  {
    id: 'radar-agent-loop',
    name: 'RADAR Agent Loop runtime',
    kind: 'internal_tool',
    origin: 'internal',
    trustLevel: 'internal',
    requestedPermissions: ['knowledge.read', 'tasks.read', 'tasks.write'],
    note: 'Phase 1-4 agent loop: queue, scheduler, workers, collaboration.',
  },
];

class ExtensionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ExtensionError';
    this.code = code;
    Object.assign(this, details);
  }
}

function createExtensionRegistry({ filePath, now = () => new Date() } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    throw new ExtensionError('INVALID_PATH', 'A registry filePath is required');
  }
  const path = resolve(filePath);

  function load() {
    if (!existsSync(path)) {
      const seeded = {
        extensions: SEED_EXTENSIONS.map((e) => ({
          ...e,
          recordId: `ext_${randomUUID()}`,
          lifecycle: 'DISCOVERED',
          installedAt: null,
          enabledAt: null,
          permissionReview: null,
          approval: null,
          executable: false,
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
        })),
      };
      persist(seeded);
      return seeded;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || !Array.isArray(parsed.extensions)) {
      throw new ExtensionError('CORRUPT_REGISTRY', `Extension registry is malformed: ${path}`);
    }
    return parsed;
  }

  function persist(state) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, path);
  }

  function find(state, id) {
    const extension = state.extensions.find((e) => e.id === id);
    if (!extension) throw new ExtensionError('EXTENSION_NOT_FOUND', `No extension: ${id}`, { id });
    return extension;
  }

  function transition(extension, to, { actorId = null, note = null } = {}) {
    if (!EXTENSION_LIFECYCLE.includes(to)) throw new ExtensionError('UNKNOWN_STATE', `Unknown lifecycle state: ${to}`);
    if (!(TRANSITIONS[extension.lifecycle] || []).includes(to)) {
      throw new ExtensionError('ILLEGAL_TRANSITION', `Illegal extension transition: ${extension.lifecycle} → ${to}`, { from: extension.lifecycle, to });
    }
    const from = extension.lifecycle;
    extension.lifecycle = to;
    extension.updatedAt = now().toISOString();
    if (to === 'INSTALLED') extension.installedAt = extension.updatedAt;
    if (to === 'ENABLED') extension.enabledAt = extension.updatedAt;
    if (to === 'REMOVED') { extension.enabledAt = null; }
    if (actorId || note) {
      extension.history = [...(extension.history || []), { at: extension.updatedAt, from, to, actorId, note }];
    }
    return extension;
  }

  return {
    filePath: path,

    list() {
      return load().extensions.map((e) => ({ ...e, requestedPermissions: [...(e.requestedPermissions || [])] }));
    },

    get(id) {
      const extension = find(load(), id);
      return { ...extension };
    },

    /** Register a newly discovered extension (catalogue additions). */
    discover(input) {
      if (!input || !input.id || !input.name) throw new ExtensionError('INVALID_INPUT', 'An extension id and name are required');
      const state = load();
      if (state.extensions.some((e) => e.id === input.id && e.lifecycle !== 'REMOVED')) {
        throw new ExtensionError('DUPLICATE_EXTENSION', `Extension already registered: ${input.id}`);
      }
      const trustLevel = input.trustLevel || 'unverified_third_party';
      if (!TRUST_LEVELS.includes(trustLevel)) throw new ExtensionError('INVALID_TRUST', `Unknown trust level: ${trustLevel}`);
      const requestedPermissions = input.requestedPermissions || [];
      for (const permission of requestedPermissions) {
        if (!PERMISSIONS[permission]) throw new ExtensionError('UNKNOWN_PERMISSION', `Unknown permission: ${permission}`, { permission });
      }
      const extension = {
        id: input.id,
        name: input.name,
        kind: input.kind || 'custom',
        origin: input.origin || 'custom',
        trustLevel,
        requestedPermissions,
        note: input.note || null,
        recordId: `ext_${randomUUID()}`,
        lifecycle: 'DISCOVERED',
        installedAt: null,
        enabledAt: null,
        permissionReview: null,
        approval: null,
        executable: false,
        history: [],
        createdAt: now().toISOString(),
        updatedAt: now().toISOString(),
      };
      state.extensions.push(extension);
      persist(state);
      return { ...extension };
    },

    /** Review an extension: trust assessment and permission review record. */
    review(id, { actorId, trustLevel = null, note = null } = {}) {
      if (!actorId) throw new ExtensionError('ACTOR_REQUIRED', 'A reviewer identity is required');
      const state = load();
      const extension = find(state, id);
      transition(extension, 'REVIEWED', { actorId, note });
      if (trustLevel) {
        if (!TRUST_LEVELS.includes(trustLevel)) throw new ExtensionError('INVALID_TRUST', `Unknown trust level: ${trustLevel}`);
        extension.trustLevel = trustLevel;
      }
      extension.permissionReview = {
        reviewedBy: actorId,
        reviewedAt: now().toISOString(),
        requestedPermissions: [...(extension.requestedPermissions || [])],
        note,
      };
      persist(state);
      return { ...extension };
    },

    install(id, { actorId }) {
      if (!actorId) throw new ExtensionError('ACTOR_REQUIRED', 'An installer identity is required');
      const state = load();
      const extension = find(state, id);
      transition(extension, 'INSTALLED', { actorId });
      persist(state);
      return { ...extension };
    },

    configure(id, { actorId, configuration = {} }) {
      if (!actorId) throw new ExtensionError('ACTOR_REQUIRED', 'A configurator identity is required');
      const state = load();
      const extension = find(state, id);
      transition(extension, 'CONFIGURED', { actorId });
      extension.configuration = configuration;
      persist(state);
      return { ...extension };
    },

    /**
     * Enable an extension. Requires CONFIGURED state, a recorded permission
     * review, and explicit approval for any high-risk permission. Unverified
     * third-party extensions can never be enabled.
     */
    enable(id, { actorId, approval = null } = {}) {
      if (!actorId) throw new ExtensionError('ACTOR_REQUIRED', 'An enabling identity is required');
      const state = load();
      const extension = find(state, id);
      if (!(TRANSITIONS[extension.lifecycle] || []).includes('ENABLED')) {
        throw new ExtensionError('ILLEGAL_TRANSITION', `Illegal extension transition: ${extension.lifecycle} → ENABLED`, { from: extension.lifecycle, to: 'ENABLED' });
      }
      if (extension.trustLevel === 'unverified_third_party') {
        throw new ExtensionError('EXTENSION_UNTRUSTED', 'Unverified third-party extensions can never be enabled', { id });
      }
      if (!extension.permissionReview) {
        throw new ExtensionError('PERMISSION_REVIEW_REQUIRED', 'A permission review is required before enabling', { id });
      }
      const highRisk = (extension.requestedPermissions || []).filter((p) => HIGH_RISK_PERMISSIONS.includes(p));
      if (highRisk.length > 0) {
        if (!approval || !approval.approvedBy || approval.approved !== true) {
          throw new ExtensionError('APPROVAL_REQUIRED', `High-risk permissions require approval: ${highRisk.join(', ')}`, { id, highRisk });
        }
        extension.approval = { approvedBy: approval.approvedBy, approvedAt: now().toISOString(), permissions: highRisk };
      }
      transition(extension, 'ENABLED', { actorId });
      persist(state);
      return { ...extension };
    },

    disable(id, { actorId }) {
      const state = load();
      const extension = find(state, id);
      transition(extension, 'DISABLED', { actorId: actorId || null });
      persist(state);
      return { ...extension };
    },

    remove(id, { actorId }) {
      const state = load();
      const extension = find(state, id);
      if (extension.lifecycle === 'ENABLED') {
        throw new ExtensionError('MUST_DISABLE_FIRST', 'Disable the extension before removal', { id });
      }
      transition(extension, 'REMOVED', { actorId: actorId || null });
      persist(state);
      return { ...extension };
    },

    /** Permission review summary for the admin permission review screen. */
    permissionReview() {
      return load().extensions
        .filter((e) => e.lifecycle !== 'REMOVED')
        .map((e) => ({
          id: e.id,
          name: e.name,
          trustLevel: e.trustLevel,
          lifecycle: e.lifecycle,
          requestedPermissions: (e.requestedPermissions || []).map((p) => ({ permission: p, risk: PERMISSIONS[p] || 'unknown' })),
          highRiskPermissions: (e.requestedPermissions || []).filter((p) => HIGH_RISK_PERMISSIONS.includes(p)),
          reviewed: Boolean(e.permissionReview),
          approval: e.approval || null,
          executable: false,
        }));
    },
  };
}

module.exports = {
  ExtensionError,
  EXTENSION_LIFECYCLE,
  TRANSITIONS,
  TRUST_LEVELS,
  PERMISSIONS,
  HIGH_RISK_PERMISSIONS,
  SEED_EXTENSIONS,
  createExtensionRegistry,
};
