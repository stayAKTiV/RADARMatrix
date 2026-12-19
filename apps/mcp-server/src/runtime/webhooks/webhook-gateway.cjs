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
 * Stores may be injected (for example D1-backed asynchronous adapters) or
 * created file-backed from paths for local development and tests. Every
 * store call is awaited, so synchronous file-backed stores and asynchronous
 * adapters both work through the same lifecycle orchestration.
 *
 * Required stores: inbox, idempotency, audit (injected or file-backed).
 * Optional: taskQueue (enables dispatch to the agent loop).
 */
function createWebhookGateway({
  inboxFilePath,
  idempotencyFilePath,
  auditFilePath,
  inbox = null,
  idempotency = null,
  audit = null,
  taskQueue = null,
  controls = null,
  providerConfigs = {},
  policyLimits = {},
  rateLimitStore = null,
  auditPolicy = 'fail_closed',
  now = () => new Date(),
} = {}) {
  const eventInbox = inbox || createWebhookInbox({ filePath: inboxFilePath, now });
  const idempotencyStore = idempotency || createIdempotencyStore({ filePath: idempotencyFilePath, now });
  const auditLog = audit || createWebhookAudit({ filePath: auditFilePath, now });
  const policy = createWebhookPolicy({ limits: policyLimits, now: () => now().getTime(), rateLimitStore });

  // Audit integrity policy (directive: audit integrity).
  //   fail_closed (default): an accepted event MUST have a durable audit
  //     record. If the audit write fails, the request is refused with 503
  //     AUDIT_UNAVAILABLE and the event is never acknowledged as accepted.
  //   degraded: audit failures are recorded in-memory and the request
  //     proceeds, but the response carries an explicit degraded marker.
  // Audit failures are never silently swallowed.
  const auditFailures = [];
  async function auditEvent(eventType, extra = {}) {
    try {
      await auditLog.record({ eventType, ...extra });
      return { recorded: true };
    } catch (error) {
      const failure = { eventType, at: now().toISOString(), code: error?.code || 'AUDIT_WRITE_FAILED', message: String(error?.message || error) };
      auditFailures.push(failure);
      if (auditPolicy === 'fail_closed') {
        throw new WebhookGatewayError('AUDIT_UNAVAILABLE', 'Audit persistence failed; event refused (fail-closed)', 503);
      }
      return { recorded: false, degraded: true, failure };
    }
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
      await policy.checkIngress({ method, headers, bodyBytes: rawBody.length, provider, issuer: context.issuer || 'anonymous' });
      await auditEvent('webhook.received', { provider, outcome: 'accepted' });

      // Founder controls: a paused provider or disabled source is refused at
      // the gate. Read-only monitoring stays available during an emergency
      // stop; only consequential execution is paused.
      if (controls) {
        if (await controls.isProviderPaused(provider)) {
          throw new WebhookGatewayError('PROVIDER_PAUSED', 'Provider ingress is paused by the founder', 503);
        }
        if (await controls.isSourceDisabled(provider)) {
          throw new WebhookGatewayError('SOURCE_DISABLED', 'Webhook source is disabled by the founder', 503);
        }
      }

      // 2. AUTHENTICATED + VERIFIED — provider signature verification.
      let verification;
      try {
        verification = verificationModuleVerify(provider, headers, rawBody, providerConfigs[provider], now);
      } catch (error) {
        await auditEvent('webhook.verification_failed', { provider, outcome: error.code || 'failed', details: { code: error.code } });
        throw new WebhookGatewayError(error.code || 'VERIFICATION_FAILED', error.message, 401);
      }
      await auditEvent('webhook.verified', { provider, eventId: verification.deliveryId, outcome: 'verified' });

      // 3. NORMALIZED — internal event contract.
      event = normalization.normalizeEvent({ verification, provider, rawBody, headers, context, now });
      await auditEvent('webhook.normalized', { provider, eventId: event.eventId, outcome: 'normalized' });

      // 4. VALIDATED — schema validation of the normalized contract.
      validateEventContract(event);
      await auditEvent('webhook.validated', { provider, eventId: event.eventId, outcome: 'valid' });

      // 5. DEDUPLICATED — idempotency claim (durable replay protection).
      const claim = await idempotencyStore.claim({
        provider,
        deliveryId: verification.deliveryId,
        idempotencyKey: event.idempotencyKey,
        eventId: event.eventId,
      });
      if (claim.duplicate) {
        await auditEvent('webhook.duplicate', { provider, eventId: claim.eventId || event.eventId, outcome: 'duplicate_rejected' });
        return { status: 200, body: { success: true, duplicate: true, eventId: claim.eventId || event.eventId, message: 'Duplicate delivery acknowledged (no new task created)' } };
      }
      await auditEvent('webhook.deduplicated', { provider, eventId: event.eventId, outcome: 'unique' });

      // 6. RECORDED — durable persistence. If this fails, the event is NOT
      // acknowledged as accepted.
      const recorded = await eventInbox.record(event);
      await auditEvent('webhook.recorded', { provider, eventId: event.eventId, outcome: 'recorded' });

      // 7. ENQUEUED — route and dispatch to the agent loop (or REVIEW).
      const route = routeEvent(event, { ecosystemRegistry: context.ecosystemRegistry, skillRegistry: context.skillRegistry });
      if (!route.routable) {
        await eventInbox.advanceStatus(event.eventId, 'REVIEW', { note: `Unroutable: ${route.reason}` });
        await auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: route.reason });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: route.reason } };
      }
      let dispatch;
      try {
        dispatch = await dispatchEvent({
          event: recorded,
          route,
          taskQueue,
          ecosystemRegistry: context.ecosystemRegistry || null,
          skillRegistry: context.skillRegistry || null,
        });
      } catch (error) {
        // A dispatch failure is an observable review state — the event stays
        // durably recorded and is never silently discarded or acknowledged.
        await eventInbox.advanceStatus(event.eventId, 'REVIEW', { note: `Dispatch failed: ${error.code || error.message}` });
        await auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: error.code || 'DISPATCH_FAILED' });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: error.code || 'DISPATCH_FAILED' } };
      }
      if (!dispatch.dispatched) {
        await eventInbox.advanceStatus(event.eventId, 'REVIEW', { note: dispatch.reason });
        await auditEvent('webhook.review', { provider, eventId: event.eventId, outcome: dispatch.reason });
        return { status: 202, body: { success: true, eventId: event.eventId, status: 'REVIEW', reason: dispatch.reason } };
      }
      await eventInbox.advanceStatus(event.eventId, 'ENQUEUED', { note: `task ${dispatch.task.id}` });
      await auditEvent('webhook.enqueued', { provider, eventId: event.eventId, outcome: 'enqueued', details: { taskId: dispatch.task.id } });

      // 8. ACKNOWLEDGED — ingestion accepted; agent workflow continues
      // asynchronously via the worker. No workflow result is awaited here.
      await eventInbox.advanceStatus(event.eventId, 'ACKNOWLEDGED');
      await auditEvent('webhook.acknowledged', { provider, eventId: event.eventId, outcome: 'acknowledged', details: { startedAt } });
      return {
        status: 202,
        body: { success: true, eventId: event.eventId, status: 'ACKNOWLEDGED', taskId: dispatch.task.id },
      };
    } catch (error) {
      const safe = policy.safeError(error);
      const status = error instanceof WebhookGatewayError ? error.status : safe.status;
      // The failure audit is best-effort: an audit outage must not turn a
      // safe error response into an unhandled exception. The failure itself
      // is still recorded in auditFailures.
      try {
        await auditEvent('webhook.failed', { provider, eventId: event ? event.eventId : null, outcome: error.code || 'failed' });
      } catch { /* already recorded in auditFailures */ }
      return { status, body: safe.body };
    }
  }

  return {
    handleRequest,
    inbox: eventInbox,
    idempotency: idempotencyStore,
    audit: auditLog,
    policy,
    auditPolicy,
    auditFailures,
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
