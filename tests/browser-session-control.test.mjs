import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createScreenSession,
  assignAgentControl,
  takeOverScreenSession,
  returnControlToAgent,
  pauseScreenSession,
  releaseScreenSession,
} from '../apps/matrix-api/browser-session-contract.mjs';

test('agent and founder transfer one control lease without concurrent owners', () => {
  const initial = createScreenSession({ id: 's1', workspaceId: 'w1', projectId: 'p1' });
  const agent = assignAgentControl(initial, { expectedEpoch: 0, agentId: 'radar_orchestrator' });
  assert.equal(agent.state, 'agent-driven');
  assert.deepEqual(agent.owner, { type: 'agent', id: 'radar_orchestrator' });

  const user = takeOverScreenSession(agent, { expectedEpoch: 1, userId: 'founder' });
  assert.equal(user.state, 'user-takeover');
  assert.deepEqual(user.owner, { type: 'user', id: 'founder' });
  assert.equal(user.controlEpoch, 2);

  const resumed = returnControlToAgent(user, { expectedEpoch: 2, agentId: 'radar_orchestrator' });
  assert.equal(resumed.state, 'agent-driven');
  assert.deepEqual(resumed.owner, { type: 'agent', id: 'radar_orchestrator' });
  assert.equal(resumed.controlEpoch, 3);
});

test('stale writers are fenced by the control epoch', () => {
  const session = assignAgentControl(
    createScreenSession({ id: 's2', workspaceId: 'w1', projectId: 'p1' }),
    { expectedEpoch: 0, agentId: 'agent-a' },
  );
  assert.throws(
    () => takeOverScreenSession(session, { expectedEpoch: 0, userId: 'founder' }),
    (error) => error.code === 'CONTROL_EPOCH_CONFLICT',
  );
});

test('a user cannot take over a session that is not agent-driven', () => {
  const session = createScreenSession({ id: 's3', workspaceId: 'w1', projectId: 'p1' });
  assert.throws(
    () => takeOverScreenSession(session, { expectedEpoch: 0, userId: 'founder' }),
    (error) => error.code === 'INVALID_CONTROL_TRANSITION',
  );
});

test('paused sessions can be resumed by an agent, released sessions cannot', () => {
  const provisioned = createScreenSession({ id: 's4', workspaceId: 'w1', projectId: 'p1' });
  const agent = assignAgentControl(provisioned, { expectedEpoch: 0, agentId: 'agent-a' });
  const paused = pauseScreenSession(agent, { expectedEpoch: 1 });
  const resumed = assignAgentControl(paused, { expectedEpoch: 2, agentId: 'agent-a' });
  assert.equal(resumed.state, 'agent-driven');
  const released = releaseScreenSession(resumed, { expectedEpoch: 3 });
  assert.equal(released.state, 'released');
  assert.throws(
    () => assignAgentControl(released, { expectedEpoch: 4, agentId: 'agent-a' }),
    (error) => error.code === 'SESSION_RELEASED',
  );
});
