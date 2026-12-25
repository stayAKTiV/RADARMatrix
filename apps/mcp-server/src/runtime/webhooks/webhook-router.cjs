'use strict';

/**
 * RADARMatrix Webhook Router (directive: webhook gateway)
 *
 * Resolves a normalized event to its project, department and responsible
 * agent using the EXISTING agent-loop engine — never by name resemblance.
 * Unroutable events are classified into an observable REVIEW state; they are
 * never silently discarded.
 */

const loopEngine = require('../agent-loop-engine.cjs');
const { cataloguePolicy } = require('./webhook-normalization.cjs');

class WebhookRouterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WebhookRouterError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Resolve an event's routing. Returns:
 *   { routable: true, projectId, departmentId, agentId, resolution }
 *   { routable: false, reason, category }  — observable review state
 */
function routeEvent(event, { ecosystemRegistry, skillRegistry } = {}) {
  const policy = cataloguePolicy(event.eventType);
  const category = event.category || (policy ? policy.category : 'unclassified');

  // Project resolution: explicit binding on the event, else catalogue/project
  // hints, else unidentified (honest — never invented).
  let projectId = event.projectId || null;
  if (!projectId && policy && policy.defaultDepartment) {
    // Department hint from catalogue; project stays unidentified unless bound.
  }

  // Agent resolution reuses the existing engine's skill-based routing. The
  // event type is mapped to a routing text signal through the catalogue;
  // unroutable event types fall into REVIEW instead of being guessed.
  const routingText = event.routingText || buildRoutingText(event, policy);
  if (!routingText) {
    return { routable: false, reason: 'NO_ROUTING_SIGNAL', category, eventId: event.eventId };
  }

  let resolution;
  try {
    resolution = loopEngine.resolveTask({
      text: routingText,
      projectId,
      ecosystemRegistry,
      skillRegistry,
    });
  } catch (error) {
    if (error.code === 'NO_AGENT_ASSIGNED' || error.code === 'UNKNOWN_PROJECT') {
      return { routable: false, reason: error.code, category, eventId: event.eventId, detail: error.message };
    }
    throw new WebhookRouterError('ROUTING_FAILED', error.message, { cause: error });
  }

  return {
    routable: true,
    projectId: resolution.projectId,
    departmentId: (policy && policy.defaultDepartment) || null,
    agentId: resolution.agentId,
    resolution,
    category,
    eventId: event.eventId,
  };
}

/**
 * Build a routing text signal from the event. Event types with a catalogue
 * department hint but no engine-routable signal are honestly unroutable —
 * they go to REVIEW rather than being force-matched.
 */
function buildRoutingText(event, policy) {
  // Repository/CI events route to engineering via their concrete signals.
  if (event.category === 'repository' || event.category === 'ci_deployment') {
    const summary = event.payloadSummary || {};
    const parts = ['repository', 'code', 'engineering'];
    if (summary.action) parts.push(String(summary.action).replace(/_/g, ' '));
    if (event.eventType === 'push') parts.push('commit changes');
    if (event.eventType === 'workflow_run' || event.eventType === 'check_run') {
      parts.push(summary.conclusion === 'failure' ? 'CI failure debug incidents tests' : 'CI checks tests');
    }
    if (summary.repository) parts.push(`repository ${summary.repository}`);
    return parts.join(' ');
  }
  // Other categories carry a department policy but no engine-routable text
  // signal yet — they are classified into REVIEW for owner routing rules.
  return null;
}

module.exports = { WebhookRouterError, routeEvent, buildRoutingText };
