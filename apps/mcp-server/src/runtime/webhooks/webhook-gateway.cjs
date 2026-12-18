'use strict';

/**
 * RADARMatrix Webhook Gateway (directive: webhook gateway)
 *
 * The ingress orchestrator. Enforces the complete event lifecycle:
 *
 *   RECEIVED → AUTHENTICATED → VERIFIED → NORMALIZED → VALIDATED →
 *   DEDUPLICATED → RECORDED → ENQUEUED → ACKNOWLEDGED
 *
 * An event never reaches an agent before authentication, verification,
 * schema validation and durable persistence succeed. A successfully
 * persisted event is acknowledged WITHOUT waiting for the agent workflow to
 * finish. An event is NEVER acknowledged as accepted if durable recording
 * fails.
 *
 * Security: every incoming event is untrusted. No secret or token is logged,
 * no raw credential is stored, no untrusted payload is executed, and error
 * responses are safe (see webhook-policy safeError).
 */

const verification = require('./webhook-verification.cjs');
const normalization = require('./webhook-normalization.cjs');
const { createIdempotencyStore } = require('./webhook-idempotency.cjs');
const { createWebhookInbox } = require('./webhook-inbox.cjs');
const { createWebhookPolicy } = require('./webhook-policy.cjs');
const { createWebhookAudit } = require('./webhook-audit.cjs');
const { routeEvent } = require('./webhook-router.cjs');
const { dispatchEvent } = require('./webhook-dispatch.cjs');

class WebhookGatewayError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WebhookGatewayError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

/**
 * Create the webhook gateway with its durable stores.
 *
 * Required stores (file-backed for local development and tests; D1-backed
 * adapters implement the same interfaces in production):
 *   - inboxFilePath, idempotencyFilePath, auditFilePath
 * Optional: taskQueue (enables dispatch to the agent loop).
 */
function createWebhookGateway({
  inboxFilePath,
  idempotencyFilePath,
  auditFilePath,
  taskQueue = null,
  providerConfigs = {},
  policyLimits = {},
  now = () => new Date(),
} = {}) {
  const inbox = createWebhookInbox({ filePath: inboxFilePath, now });
  const idempotency = createIdempotencyStore({ filePath: idempotencyFilePath, now });
  const audit = createWebhookAudit({ filePath: auditFilePath, now });
  const policy = createWebhookPolicy({ limits: policyLimits, now: () => now().getTime() });

  function auditEvent(eventType, extra = {}) {
    try { audit.record({ eventType, ...extra }); } catch { /* audit failure never masks the primary outcome */ }
  }

  /**
   * Process one webhook HTTP request through the full lifecycle.
   *
   * @param {object} request
   * @param {string} request.provider  provider adapter name
   * @param {string} request.method    HTTP method (must be POST)
   * @param {object} request.headers   lowercased headers
   * @param {Buffer} request.rawBody   exact request bytes
   * @param {object} [request.context] workspace/project/account context
   * @returns {Promise<{status, body}>} safe HTTP response
   */
  async function handleRequest({ provider, method, headers = {}, rawBody, context = {} } = {}) {
    const startedAt = now().toISOString();
    let event = null;

    try {
      // 1. RECEIVED / policy gate (POST-only, content-type, size, rate limit).
      policy.checkIngress({ method, headers, bodyBytes: rawBody.length, provider, issuer: context.issuer || 'anonymous' });
      auditEvent('webhook.received', { provider, outcome: 'accepted' });

      // 2. AUTHENTICATED + VERIFIED — provider signature verification.
      let verification;
      try {
        verification = verificationModuleVerify(provider, headers, rawBody, providerConfigs[provider], now);
      } catch (error) {
        auditEvent('webhook.verification_failed', { provider, outcome: error.code || 'failed', details: { code: error.code } });
        throw new WebhookGatewayError(error.code || 'VERIFICATION_FAILED', error.message, 401);
      }
      auditEvent('webhook.verified', { provider, eventId: verification.deliveryId, outcome: 'verified' });

      // 3. NORMALIZED — internal event contract.
      event = normalization.normalizeEvent({ verification, provider, rawBody, headers, context, now });
      auditEvent('webhook.normalized', { provider, eventId: event.eventId, outcome: 'normalized' });

      // 4. VALIDATED — schema validation of the normalized contract.
      validateEventContract(event);
      auditEvent('webhook.validated', { provider, eventId: event.eventId, outcome: 'valid' });

      // 5. DEDUPLICATED — idempotency claim (durable replay protection).
      const claim = idempotency.claim({
        provider,
        deliveryId: verification.deliveryId,
        idempotencyKey: event.idempotencyKey,
        eventId: event.eventId,
      });
      if (claim.duplicate) {
        auditEvent('webhook.duplicate', { provider, eventId: claim.eventId || event.eventId, outcome: 'duplicate_rejected' });
        return { status: 200, body: { success: true, duplicate: true, message: 'Duplicate delivery acknowledged (no new task created)' } };
      }
      auditEvent('webhook.deduplicated', { provider, eventId: event.eventId, outcome: 'unique' });

      // 6. RECORDED — durable persistence. If this fails, the event is NOT
      // acknowledged as accepted.
      const recorded = inbox.record(event);
      auditEvent('webhook.recorded', { provider, eventId: event.eventId, outcome: 'recorded' });

      // 7. ENQUEUED — route and dispatch to the agent loop (or REVIEW).
      const route = routeEvent(event, { ecosystemRegistry: context.ecosystemRegistry, skillRegistry: context.skillRegistry });
      if (!route.routable) {
        inbox.advanceStatus(event.eventId, 'REVIEW', { note: `Unroutable: ${route.reason}` });
        auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: route.reason });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: route.reason } };
      }
      let dispatch;
      try {
        dispatch = dispatchEvent({ event: recorded, route, taskQueue });
      } catch (error) {
        // A dispatch failure is an observable review state — the event stays
        // durably recorded and is never silently discarded or acknowledged.
        inbox.advanceStatus(event.eventId, 'REVIEW', { note: `Dispatch failed: ${error.code || error.message}` });
        auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: error.code || 'DISPATCH_FAILED' });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: error.code || 'DISPATCH_FAILED' } };
      }
      if (!dispatch.dispatched) {
        inbox.advanceStatus(event.eventId, 'REVIEW', { note: dispatch.reason });
        auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: dispatch.reason });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: dispatch.reason } };
      }
      inbox.advanceStatus(event.eventId, 'ENQUEUED', { note: `task ${dispatch.task.id}` });
      auditEvent('webhook.enqueued', { provider, eventId: event.eventId, outcome: 'enqueued', details: { taskId: dispatch.task.id } });

      // 8. ACKNOWLEDGED — ingestion accepted; agent workflow continues
      // asynchronously via the worker. No workflow result is awaited here.
      inbox.advanceStatus(event.eventId, 'ACKNOWLEDGED');
      auditEvent('webhook.acknowledged', { provider, eventId: event.eventId, outcome: 'acknowledged', details: { startedAt } });
      return {
        status: 202,
        body: { success: true, eventId: event.eventId, status: 'ACKNOWLEDGED', taskId: dispatch.task.id },
      };
    } catch (error) {
      const safe = policy.safeError(error);
      const status = error instanceof WebhookGatewayError ? error.status : safe.status;
      auditEvent('webhook.failed', { provider, eventId: event ? event.eventId : null, outcome: error.code || 'failed' });
      return { status, body: safe.body };
    }
  }

  return {
    handleRequest,
    inbox,
    idempotency,
    audit,
    policy,
  };
}

/** Strict validation of the normalized internal event contract. */
function validateEventContract(event) {
  const required = ['eventId', 'eventType', 'sourceProvider', 'receivedAt', 'idempotencyKey', 'schemaVersion', 'correlationId', 'priority', 'payloadReference', 'verificationStatus', 'processingStatus'];
  for (const field of required) {
    if (event[field] === undefined || event[field] === null || event[field] === '') {
      throw new WebhookGatewayError('INVALID_EVENT_CONTRACT', `Normalized event missing required field: ${field}`, 422);
    }
  }
  if (!['P0', 'P1', 'P2', 'P3', 'P4'].includes(event.priority)) {
    throw new WebhookGatewayError('INVALID_EVENT_CONTRACT', 'Invalid event priority', 422);
  }
  if (event.verificationStatus !== 'VERIFIED') {
    throw new WebhookGatewayError('INVALID_EVENT_CONTRACT', 'Event must be VERIFIED', 422);
  }
  return true;
}

// Indirection keeps the verification call explicit and testable. Verifiers
// expect `now` as a function returning epoch milliseconds.
function verificationModuleVerify(provider, headers, rawBody, config, now) {
  return verification.verifyRequest({ provider, headers, rawBody, config, now: () => now().getTime() });
}

module.exports = { WebhookGatewayError, createWebhookGateway, validateEventContract };
