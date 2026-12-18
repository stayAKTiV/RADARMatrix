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
 * Select the executing agent through the existing routing registry and the
 * ecosystem reconciliation mapping. Returns null when no route matches —
 * the work is then unroutable and must not be guessed.
 */
function selectAgent({ text, ecosystemRegistry = eco.loadAgentRegistry() } = {}) {
  let plan;
  try {
    plan = routing.planTask(text);
  } catch (error) {
    throw new LoopEngineError('ROUTING_FAILED', `Task routing failed: ${error.message}`);
  }
  const primary = (plan.assignments || [])[0];
  if (!primary || !primary.agent || !primary.agent.id) return null;

  const mapping = (ecosystemRegistry.reconciliation && ecosystemRegistry.reconciliation.mapping) || {};
  const ecosystemAgent = (ecosystemRegistry.agents || []).find((agent) => {
    if (mapping[agent.id]) return mapping[agent.id] === primary.agent.id;
    return agent.existingRegistryId === primary.agent.id || agent.id === primary.agent.id;
  });
  if (!ecosystemAgent) return null;

  return {
    agentId: ecosystemAgent.id,
    routingAgentId: primary.agent.id,
    routingCategory: primary.category || null,
    skillIds: primary.skillIds || ecosystemAgent.skills || [],
    rationale: primary.rationale || null,
  };
}

/**
 * Resolve a task before it enters the queue: identify the project and select
 * the executing agent. Throws when the work cannot be routed honestly.
 */
function resolveTask({ text, projectId = null, ecosystemRegistry = eco.loadAgentRegistry(), skillRegistry = eco.loadSkillRegistry() } = {}) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new LoopEngineError('INVALID_INPUT', 'Task text is required for understanding and routing');
  }
  const projects = skillRegistry.projects || [];
  const project = identifyProject({ text, projectId, projects });
  const selection = selectAgent({ text, ecosystemRegistry });
  if (!selection) {
    throw new LoopEngineError('NO_AGENT_ASSIGNED', `No registered agent can be selected for: "${text}"`, { text });
  }
  return {
    text: text.trim(),
    projectId: project.projectId,
    projectReason: project.reason,
    agentId: selection.agentId,
    routingAgentId: selection.routingAgentId,
    routingCategory: selection.routingCategory,
    skillIds: selection.skillIds,
    rationale: selection.rationale,
  };
}

/**
 * UNDERSTAND → PRIORITISE → PLAN → ASSIGN, then enqueue. The task enters the
 * queue at cycle stage ASSIGN with the resolution recorded in its input.
 */
function submitTask(queue, { text, input = null, projectId = null, departmentId = null, priority = 'P2', requiresApproval = false, maxAttempts = null, ecosystemRegistry, skillRegistry } = {}) {
  const resolution = resolveTask({ text, projectId, ecosystemRegistry, skillRegistry });
  const task = queue.enqueue({
    kind: 'agent.plan',
    agentId: resolution.agentId,
    input: { ...(input || { request: resolution.text }), resolution },
    projectId: resolution.projectId,
    departmentId: departmentId || null,
    priority,
    requiresApproval,
    cycleStage: 'ASSIGN',
    ...(maxAttempts ? { maxAttempts } : {}),
  });
  // Record the completed understanding/planning/assignment stages by
  // enqueueing directly at cycle stage ASSIGN.
  return { task, resolution };
}

module.exports = {
  LoopEngineError,
  KNOWN_PROJECT_KEYWORDS,
  identifyProject,
  selectAgent,
  resolveTask,
  submitTask,
};
