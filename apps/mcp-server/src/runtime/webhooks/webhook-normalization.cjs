'use strict';

/**
 * RADARMatrix Webhook Normalization (directive: webhook gateway)
 *
 * Normalizes provider-specific payloads into one internal event contract and
 * classifies events against a versioned event catalogue with routing
 * policies. Sensitive provider payloads are never copied into ordinary
 * logs — only a protected payload reference is retained.
 *
 * The internal event contract (schemaVersion 1):
 *   eventId, eventType, sourceProvider, sourceAccountId, workspaceId,
 *   projectId, occurredAt, receivedAt, idempotencyKey, schemaVersion,
 *   correlationId, priority, payloadReference, verificationStatus,
 *   processingStatus
 */

const crypto = require('node:crypto');

class WebhookNormalizationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookNormalizationError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Versioned event catalogue. Every event type has a routing policy:
 * business domain, project binding hints, department, priority default and
 * approval requirement. Routing resolution itself reuses the existing agent
 * loop engine — this catalogue supplies the event-side policy only.
 */
const EVENT_CATALOGUE = {
  schemaVersion: 1,
  categories: {
    repository: {
      description: 'GitHub repository events (push, pull_request, issues, releases).',
      defaultPriority: 'P2',
      defaultDepartment: 'software-engineering',
      requiresApproval: false,
      eventTypes: ['push', 'pull_request', 'pull_request_review', 'issues', 'issue_comment', 'create', 'delete', 'release'],
    },
    ci_deployment: {
      description: 'CI and deployment events (workflow_run, check_run).',
      defaultPriority: 'P1',
      defaultDepartment: 'software-engineering',
      requiresApproval: false,
      eventTypes: ['workflow_run', 'check_run'],
    },
    social_media: {
      description: 'Social media platform events.',
      defaultPriority: 'P3',
      defaultDepartment: 'music-marketing',
      requiresApproval: true, // external content is untrusted; consequential actions need approval
      eventTypes: ['social.mention', 'social.message'],
    },
    community: {
      description: 'Community and fan events.',
      defaultPriority: 'P3',
      defaultDepartment: 'fan-experience',
      requiresApproval: true,
      eventTypes: ['community.comment', 'community.moderation'],
    },
    artist_relationship: {
      description: 'Artist relationship events.',
      defaultPriority: 'P2',
      defaultDepartment: 'artist-management',
      requiresApproval: true,
      eventTypes: ['artist.message', 'artist.update'],
    },
    advertising_analytics: {
      description: 'Advertising and analytics events.',
      defaultPriority: 'P3',
      defaultDepartment: 'data-analytics',
      requiresApproval: false,
      eventTypes: ['analytics.report', 'advertising.spend_alert'],
    },
    music_platform: {
      description: 'Music platform events (distribution, playlists).',
      defaultPriority: 'P2',
      defaultDepartment: 'music-marketing',
      requiresApproval: true,
      eventTypes: ['music.release', 'music.playlist'],
    },
    project_infrastructure: {
      description: 'Project and infrastructure events.',
      defaultPriority: 'P1',
      defaultDepartment: 'cloud-systems',
      requiresApproval: false,
      eventTypes: ['infra.alert', 'project.update'],
    },
    knowledge_sync: {
      description: 'Knowledge and skill synchronisation events.',
      defaultPriority: 'P3',
      defaultDepartment: 'ai-machine-intelligence',
      requiresApproval: false,
      eventTypes: ['knowledge.updated', 'skill.changed'],
    },
    scheduled_internal: {
      description: 'Scheduled internal tasks.',
      defaultPriority: 'P3',
      defaultDepartment: null,
      requiresApproval: false,
      eventTypes: ['schedule.due'],
    },
    security_account: {
      description: 'Security and account health events.',
      defaultPriority: 'P0',
      defaultDepartment: 'cybersecurity',
      requiresApproval: false,
      eventTypes: ['security.alert', 'account.compromise'],
    },
    composio_integration: {
      description: 'Composio V3 events (trigger messages, connected account lifecycle).',
      defaultPriority: 'P2',
      defaultDepartment: 'ai-machine-intelligence',
      requiresApproval: true, // external automation is untrusted; consequential actions need approval
      eventTypes: ['composio.trigger.message', 'composio.connected_account.expired'],
    },
    founder_approval: {
      description: 'Founder approval events.',
      defaultPriority: 'P1',
      defaultDepartment: 'executive-intelligence',
      requiresApproval: true,
      eventTypes: ['approval.requested', 'approval.decided'],
    },
  },
};

/** Look up the catalogue policy for a provider event type. */
function cataloguePolicy(eventType) {
  for (const [category, policy] of Object.entries(EVENT_CATALOGUE.categories)) {
    if (policy.eventTypes.includes(eventType)) return { category, ...policy };
  }
  return null;
}

function safeParseBody(rawBody) {
  try { return JSON.parse(rawBody.toString('utf8')); } catch { return null; }
}

function composioEventType(rawBody, headers) {
  const parsed = safeParseBody(rawBody);
  return (parsed && parsed.type) || headers['x-event-type'] || 'composio.event';
}

function composioDeliveryId(rawBody, verification) {
  const parsed = safeParseBody(rawBody);
  return (parsed && parsed.id) || verification.deliveryId || null;
}

/**
 * Normalize a verified provider delivery into the internal event contract.
 * The payload itself is NOT retained in the event record — only a sha256
 * payload reference and size, so sensitive provider content stays out of
 * ordinary logs and stores.
 */
function normalizeEvent({ verification, provider, rawBody, headers = {}, context = {}, now = () => new Date() } = {}) {
  if (!verification || verification.verified !== true) {
    throw new WebhookNormalizationError('NOT_VERIFIED', 'Event must be verified before normalization');
  }
  const receivedAt = now().toISOString();
  const eventType = provider === 'github'
    ? verification.eventType
    : provider === 'telegram'
      ? 'telegram.update'
      : provider === 'discord'
        ? 'discord.interaction'
        : provider === 'composio'
          ? composioEventType(rawBody, headers)
          : (headers['x-event-type'] || 'generic.event');

  const policy = cataloguePolicy(eventType);
  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const eventId = `evt_${crypto.randomUUID()}`;
  const idempotencyKey = provider === 'github'
    ? `github:${verification.deliveryId}`
    : provider === 'telegram'
      ? `telegram:${context.telegramUpdateId || verification.deliveryId || payloadHash}`
      : provider === 'composio'
        ? `composio:${composioDeliveryId(rawBody, verification)}`
        : `generic:${verification.deliveryId || payloadHash}`;

  // Safe payload summary for GitHub events: routing metadata only — never
  // the raw payload, never message bodies or other sensitive content.
  let payloadSummary = null;
  if (provider === 'github') {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8'));
      payloadSummary = {
        action: parsed.action || null,
        repository: parsed.repository && parsed.repository.full_name ? parsed.repository.full_name : null,
        ref: parsed.ref || null,
        workflow: parsed.workflow_run && parsed.workflow_run.name ? parsed.workflow_run.name : null,
        conclusion: parsed.workflow_run && parsed.workflow_run.conclusion ? parsed.workflow_run.conclusion : null,
      };
    } catch {
      payloadSummary = null; // malformed JSON is handled by validation downstream
    }
  }

  // Safe payload summary for Composio V3 events: envelope metadata only —
  // never raw trigger payloads, message bodies or credentials.
  // (payloadSummary is declared above for the GitHub provider path.)
  if (provider === 'composio') {
    const parsed = safeParseBody(rawBody);
    payloadSummary = {
      type: parsed ? parsed.type || null : null,
      triggerSlug: parsed && parsed.metadata ? parsed.metadata.trigger_slug || null : null,
      connectedAccountId: parsed && parsed.data ? parsed.data.id || null : null,
      toolkitSlug: parsed && parsed.data && parsed.data.toolkit ? parsed.data.toolkit.slug || null : null,
      status: parsed && parsed.data ? parsed.data.status || null : null,
      statusReason: parsed && parsed.data ? parsed.data.status_reason || null : null,
    };
  }

  const event = {
    eventId,
    eventType,
    sourceProvider: provider,
    sourceAccountId: context.sourceAccountId || null,
    workspaceId: context.workspaceId || null,
    projectId: context.projectId || null,
    occurredAt: context.occurredAt || receivedAt,
    receivedAt,
    idempotencyKey,
    schemaVersion: EVENT_CATALOGUE.schemaVersion,
    correlationId: context.correlationId || eventId,
    priority: context.priority || (policy ? policy.defaultPriority : 'P3'),
    payloadReference: { sha256: payloadHash, bytes: rawBody.length, storage: 'protected' },
    verificationStatus: 'VERIFIED',
    processingStatus: 'RECEIVED',
    // Catalogue policy (routing input, not agent selection):
    category: policy ? policy.category : 'unclassified',
    requiresApproval: policy ? policy.requiresApproval : true, // unclassified events default to approval
    routingPolicy: policy ? { defaultDepartment: policy.defaultDepartment } : null,
    payloadSummary,
  };
  return event;
}

module.exports = {
  WebhookNormalizationError,
  EVENT_CATALOGUE,
  cataloguePolicy,
  normalizeEvent,
};
