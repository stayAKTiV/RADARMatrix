/**
 * RADARMatrix shared browser/screen session control contract.
 *
 * This module defines fail-closed, generation-fenced state transitions. It is
 * not a persistence layer or remote-control transport: production callers
 * MUST run these transitions inside a durable, atomic transaction and append
 * the corresponding audit event before dispatching input.
 */
export const SCREEN_SESSION_STATES = Object.freeze([
  'provisioned',
  'agent-driven',
  'user-takeover',
  'paused',
  'released',
]);

export function createScreenSession({ id, workspaceId, projectId, taskId = null, now = new Date().toISOString() }) {
  if (![id, workspaceId, projectId].every((value) => typeof value === 'string' && value.trim())) {
    throw new TypeError('id, workspaceId and projectId are required');
  }
  return {
    id,
    workspaceId,
    projectId,
    taskId,
    state: 'provisioned',
    owner: null,
    controlEpoch: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function assertSession(session, expectedEpoch) {
  if (!session || !SCREEN_SESSION_STATES.includes(session.state)) throw new TypeError('Invalid screen session');
  if (!Number.isSafeInteger(expectedEpoch) || expectedEpoch !== session.controlEpoch) {
    const error = new Error('Screen session control epoch conflict');
    error.code = 'CONTROL_EPOCH_CONFLICT';
    throw error;
  }
  if (session.state === 'released') {
    const error = new Error('Screen session is released');
    error.code = 'SESSION_RELEASED';
    throw error;
  }
}

function transition(session, state, owner, expectedEpoch, now) {
  assertSession(session, expectedEpoch);
  return { ...session, state, owner, controlEpoch: session.controlEpoch + 1, updatedAt: now };
}

export function assignAgentControl(session, { expectedEpoch, agentId, now = new Date().toISOString() }) {
  assertSession(session, expectedEpoch);
  if (typeof agentId !== 'string' || !agentId.trim()) throw new TypeError('agentId is required');
  if (!['provisioned', 'paused', 'user-takeover'].includes(session?.state)) {
    const error = new Error('Agent cannot claim this session in its current state');
    error.code = 'INVALID_CONTROL_TRANSITION';
    throw error;
  }
  const next = transition(session, 'agent-driven', { type: 'agent', id: agentId }, expectedEpoch, now);
  return next;
}

export function takeOverScreenSession(session, { expectedEpoch, userId, now = new Date().toISOString() }) {
  if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId is required');
  if (session?.state !== 'agent-driven' || session?.owner?.type !== 'agent') {
    const error = new Error('Only an agent-driven session can be taken over');
    error.code = 'INVALID_CONTROL_TRANSITION';
    throw error;
  }
  return transition(session, 'user-takeover', { type: 'user', id: userId }, expectedEpoch, now);
}

export function returnControlToAgent(session, { expectedEpoch, agentId, now = new Date().toISOString() }) {
  if (typeof agentId !== 'string' || !agentId.trim()) throw new TypeError('agentId is required');
  if (session?.state !== 'user-takeover' || session?.owner?.type !== 'user') {
    const error = new Error('Only the current user owner can return control to an agent');
    error.code = 'INVALID_CONTROL_TRANSITION';
    throw error;
  }
  return transition(session, 'agent-driven', { type: 'agent', id: agentId }, expectedEpoch, now);
}

export function pauseScreenSession(session, { expectedEpoch, now = new Date().toISOString() }) {
  if (!['agent-driven', 'user-takeover', 'provisioned'].includes(session?.state)) {
    const error = new Error('Session cannot be paused in its current state');
    error.code = 'INVALID_CONTROL_TRANSITION';
    throw error;
  }
  return transition(session, 'paused', null, expectedEpoch, now);
}

export function releaseScreenSession(session, { expectedEpoch, now = new Date().toISOString() }) {
  return transition(session, 'released', null, expectedEpoch, now);
}
