'use strict';

/**
 * RADARMatrix Agent Loop Engine (RADAR_AGENT_LOOP, Phase 3)
 *
 * Connects the durable task queue, scheduler and worker into the operating
 * cycle: OBSERVE → UNDERSTAND → PRIORITISE → PLAN → ASSIGN → EXECUTE →
 * VERIFY → RECORD → LEARN → CONTINUE.
 *
 * Design rules (deliberate, do not relax):
 *   1. UNDERSTAND before QUEUED. A task is only enqueued after its project
 *      and executing agent are resolved. Work is never assigned merely
 *      because an agent's name resembles the task: selection runs through
 *      the existing keyword/skill routing and the registry reconciliation
 *      mapping, and unroutable work is rejected, not guessed.
 *   2. Project identification is explicit or inferred from known registered
 *      projects. When no project can be identified it is reported as
 *      unidentified — never invented.
 *   3. The cycle advances forward only, one stage at a time, and every stage
 *      transition is recorded in the task execution log.
 *   4. This module orchestrates existing, tested components. It introduces
 *      no new execution capability, model access or permissions.
 */

const loop = require('./agent-loop.cjs');
const routing = require('./agent-routing.cjs');
const eco = require('./agent-ecosystem.cjs');

class LoopEngineError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LoopEngineError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Known registered projects used for honest project identification. */
const KNOWN_PROJECT_KEYWORDS = [
  { projectId: 'radar-sonic-engine', keywords: ['sonic', 'ambient', 'soundscape', 'audio controller', 'circadian'] },
];

/** Identify the project from an explicit id or known project keywords. */
function identifyProject({ text = '', projectId = null, projects = [] } = {}) {
  if (projectId) {
    const known = projects.find((p) => p.id === projectId);
    if (!known) throw new LoopEngineError('UNKNOWN_PROJECT', `Unknown project id: ${projectId}`, { projectId });
    return { projectId, reason: 'explicit' };
  }
  const normalized = String(text).toLowerCase();
  for (const candidate of KNOWN_PROJECT_KEYWORDS) {
    if (candidate.keywords.some((keyword) => normalized.includes(keyword))) {
      const known = projects.find((p) => p.id === candidate.projectId);
      if (known) return { projectId: candidate.projectId, reason: `keyword:${candidate.keywords.find((k) => normalized.includes(k))}` };
    }
  }
  return { projectId: null, reason: 'unidentified' };
}

/**
 * Select the executing team for collaborative work. The routing plan provides
 * up to two specialist assignments (primary + supporting), each mapped to an
 * ecosystem agent. An independent verifier is selected from ecosystem agents
 * NOT on the executing team, preferring review/incident domains, so that high
 * impact work is never verified solely by the agent that performed it.
 */
function selectTeam({ text, ecosystemRegistry = eco.loadAgentRegistry() } = {}) {
  let plan;
  try {
    plan = routing.planTask(text);
  } catch (error) {
    throw new LoopEngineError('ROUTING_FAILED', `Task routing failed: ${error.message}`);
  }
  const assignments = plan.assignments || [];
  if (assignments.length === 0) return null;

  const mapping = (ecosystemRegistry.reconciliation && ecosystemRegistry.reconciliation.mapping) || {};
  const agents = ecosystemRegistry.agents || [];
  const toEcosystem = (routingAgentId) => agents.find((agent) => {
    if (mapping[agent.id]) return mapping[agent.id] === routingAgentId;
    return agent.existingRegistryId === routingAgentId || agent.id === routingAgentId;
  });

  const primaryAgent = toEcosystem(assignments[0].agent.id);
  if (!primaryAgent) return null;
  const primary = {
    agentId: primaryAgent.id,
    routingAgentId: assignments[0].agent.id,
    routingCategory: assignments[0].category || null,
    skillIds: assignments[0].skillIds || primaryAgent.skills || [],
    rationale: assignments[0].rationale || null,
  };

  const supporting = [];
  for (const assignment of assignments.slice(1)) {
    const agent = toEcosystem(assignment.agent.id);
    if (agent && agent.id !== primary.agentId && !supporting.some((s) => s.agentId === agent.id)) {
      supporting.push({
        agentId: agent.id,
        routingAgentId: assignment.agent.id,
        routingCategory: assignment.category || null,
        skillIds: assignment.skillIds || agent.skills || [],
        rationale: assignment.rationale || null,
      });
    }
  }

  // Independent verifier: not the primary and not any supporting agent.
  const teamIds = new Set([primary.agentId, ...supporting.map((s) => s.agentId)]);
  const verifierPreference = ['security', 'orchestration', 'engineering', 'intelligence'];
  let verifier = null;
  for (const domain of verifierPreference) {
    verifier = agents.find((agent) => agent.domain === domain && !teamIds.has(agent.id) && agent.id !== primary.agentId);
    if (verifier) break;
  }
  if (!verifier) verifier = agents.find((agent) => !teamIds.has(agent.id)) || null;

  return {
    primary,
    supporting,
    verifier: verifier ? { agentId: verifier.id, reason: `independent:${verifier.domain || 'unassigned'}-domain agent outside the executing team` } : null,
  };
}

/** Enforce collaboration independence: the verifier is never on the team. */
function validateCollaboration(collaboration, primaryAgentId) {
  if (!collaboration) return;
  const teamIds = new Set([primaryAgentId, ...(collaboration.supportingAgentIds || [])]);
  if (collaboration.verifierAgentId && teamIds.has(collaboration.verifierAgentId)) {
    throw new LoopEngineError('VERIFIER_NOT_INDEPENDENT', 'The verifier must be independent of the executing team');
  }
}

/**
 * Resolve a task before it enters the queue: identify the project and select
 * the executing agent. Throws when the work cannot be routed honestly.
 */
function resolveTask({ text, projectId = null, collaborate = false, ecosystemRegistry = eco.loadAgentRegistry(), skillRegistry = eco.loadSkillRegistry() } = {}) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new LoopEngineError('INVALID_INPUT', 'Task text is required for understanding and routing');
  }
  const projects = skillRegistry.projects || [];
  const project = identifyProject({ text, projectId, projects });
  const team = selectTeam({ text, ecosystemRegistry });
  if (!team) {
    throw new LoopEngineError('NO_AGENT_ASSIGNED', `No registered agent can be selected for: "${text}"`, { text });
  }
  const resolution = {
    text: text.trim(),
    projectId: project.projectId,
    projectReason: project.reason,
    agentId: team.primary.agentId,
    routingAgentId: team.primary.routingAgentId,
    routingCategory: team.primary.routingCategory,
    skillIds: team.primary.skillIds,
    rationale: team.primary.rationale,
  };
  if (collaborate) {
    const collaboration = {
      supportingAgentIds: team.supporting.map((s) => s.agentId),
      verifierAgentId: team.verifier ? team.verifier.agentId : null,
      verifierReason: team.verifier ? team.verifier.reason : null,
    };
    validateCollaboration(collaboration, resolution.agentId);
    resolution.collaboration = collaboration;
  }
  return resolution;
}

/**
 * Shared UNDERSTAND → PRIORITISE → PLAN → ASSIGN preparation. Resolves the
 * project and executing agent, then builds the queue envelope. Used by both
 * the synchronous submitTask (file-backed queues) and submitTaskAsync
 * (asynchronous persistence adapters such as D1).
 */
function prepareTask({ text, input = null, projectId = null, departmentId = null, priority = 'P2', requiresApproval = false, maxAttempts = null, collaborate = false, eventId = null, ecosystemRegistry, skillRegistry } = {}) {
  const resolution = resolveTask({ text, projectId, collaborate, ecosystemRegistry, skillRegistry });
  const envelope = {
    kind: 'agent.plan',
    agentId: resolution.agentId,
    input: { ...(input || { request: resolution.text }), resolution },
    projectId: resolution.projectId,
    departmentId: departmentId || null,
    priority,
    requiresApproval,
    collaboration: resolution.collaboration || null,
    cycleStage: 'ASSIGN',
    ...(maxAttempts ? { maxAttempts } : {}),
    ...(eventId ? { eventId } : {}),
  };
  return { resolution, envelope };
}

/**
 * UNDERSTAND → PRIORITISE → PLAN → ASSIGN, then enqueue. The task enters the
 * queue at cycle stage ASSIGN with the resolution recorded in its input.
 * Synchronous: requires a synchronous queue (file-backed task-queue.cjs).
 */
function submitTask(queue, options = {}) {
  const { resolution, envelope } = prepareTask(options);
  const task = queue.enqueue(envelope);
  // Record the completed understanding/planning/assignment stages by
  // enqueueing directly at cycle stage ASSIGN.
  return { task, resolution };
}

/**
 * Async variant of submitTask for asynchronous persistence adapters (D1).
 * Awaits queue.enqueue; synchronous queues remain compatible because
 * awaiting a plain value is a no-op.
 */
async function submitTaskAsync(queue, options = {}) {
  const { resolution, envelope } = prepareTask(options);
  const task = await queue.enqueue(envelope);
  return { task, resolution };
}

module.exports = {
  LoopEngineError,
  KNOWN_PROJECT_KEYWORDS,
  identifyProject,
  selectTeam,
  validateCollaboration,
  resolveTask,
  prepareTask,
  submitTask,
  submitTaskAsync,
};
