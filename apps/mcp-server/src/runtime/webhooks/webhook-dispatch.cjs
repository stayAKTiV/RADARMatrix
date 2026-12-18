'use strict';

/**
 * RADARMatrix Webhook Dispatch (directive: webhook gateway)
 *
 * Converts a routed event into a durable agent task through the EXISTING
 * agent-loop engine and task queue — no duplicated task logic. A duplicated
 * delivery never creates a second task (idempotency is enforced before
 * dispatch). Events requiring approval are enqueued with the approval flag
 * so consequential execution always waits at the founder gate.
 */

const loopEngine = require('../agent-loop-engine.cjs');

class WebhookDispatchError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookDispatchError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Dispatch a routed event. Returns { dispatched: true, task } or
 * { dispatched: false, reason } for review-state events.
 *
 * Async so it works with both synchronous file-backed queues and asynchronous
 * persistence adapters (D1) through the engine's submitTaskAsync.
 *
 * The task input carries the event reference (never the raw payload) so the
 * agent works from protected references, not untrusted inline content.
 */
async function dispatchEvent({ event, route, taskQueue, input = null, ecosystemRegistry = null, skillRegistry = null } = {}) {
  if (!route || !route.routable) {
    return { dispatched: false, reason: route ? route.reason : 'NOT_ROUTED', eventId: event.eventId };
  }
  if (!taskQueue) throw new WebhookDispatchError('QUEUE_REQUIRED', 'A task queue is required for dispatch');

  // Default input carries the event summary in the common agent input fields
  // so the selected agent's input schema validates, plus a protected event
  // reference — never the raw untrusted payload.
  const summary = `Webhook event ${event.eventType} from ${event.sourceProvider}: review and prepare appropriate action. Event reference ${event.eventId}.`;
  const taskInput = input || {
    request: summary,
    assignment: summary,
    question: summary,
    brief: summary,
    repository: (event.payloadSummary && event.payloadSummary.repository) || 'unspecified',
    eventReference: { eventId: event.eventId, eventType: event.eventType, provider: event.sourceProvider, payloadReference: event.payloadReference },
  };

  // The task is resolved through the EXISTING engine using the router's own
  // routing text, so dispatch selects exactly the agent the router resolved —
  // never a second, divergent guess from a generic summary.
  const routingText = route.resolution && route.resolution.text ? route.resolution.text : summary;
  let submitted;
  try {
    submitted = await loopEngine.submitTaskAsync(taskQueue, {
      text: routingText,
      input: taskInput,
      projectId: route.projectId,
      departmentId: route.departmentId,
      priority: event.priority,
      requiresApproval: event.requiresApproval === true,
      eventId: event.eventId,
      ecosystemRegistry: ecosystemRegistry || undefined,
      skillRegistry: skillRegistry || undefined,
    });
  } catch (error) {
    throw new WebhookDispatchError('DISPATCH_FAILED', error.message, { cause: error, eventId: event.eventId });
  }

  return { dispatched: true, task: submitted.task, resolution: submitted.resolution, eventId: event.eventId };
}

module.exports = { WebhookDispatchError, dispatchEvent };
