'use strict';

/**
 * RADARMatrix Master Intelligence — orchestration runtime
 *
 * The central reasoning and orchestration layer. Receives an incoming
 * request, classifies its business domain and desired outcome, selects the
 * appropriate specialist agent(s) through the existing deterministic router,
 * retrieves approved knowledge and skills, resolves a model through the
 * capability-aware router, and enqueues tracked tasks into the durable queue.
 *
 * Design rules (deliberate, do not relax):
 *   1. PLAN ≠ EXECUTION. The Master Intelligence produces structured
 *      execution plans and enqueues tasks. It never claims a task was
 *      completed when it merely planned or drafted. Completion is recorded
 *      only by the worker runtime with a verification result.
 *   2. HIERARCHY. Founder Authority → Master Intelligence → Orchestrator →
 *      Department Leads → Specialist Agents. The Master Intelligence routes
 *      through the orchestrator; it does not let any agent command another
 *      agent directly outside a tracked task.
 *   3. TRACEABILITY. Every delegation carries a task id, owner, input,
 *      output contract, status and verification requirement — persisted in
 *      the durable task queue.
 *   4. ESCALATION. Consequential decisions (anything in the execute
 *      permission class) are escalated to the founder approval queue, never
 *      resolved autonomously.
 *   5. HONESTY. The module reports what it did: planned, enqueued, routed.
 *      It never reports execution, provider invocation or business outcome
 *      that did not occur.
 */

const loop = require('./agent-loop.cjs');
const routing = require('./agent-routing.cjs');
const workforce = require('./agent-workforce.cjs');

// Business domain -> directive department (workforce map) mapping. The
// workforce map is the source of truth for which agents belong to which
// department; this table only maps the intake classifier's domain vocabulary
// onto the directive department ids.
const DOMAIN_DEPARTMENTS = Object.freeze({
  engineering: 'project-engineering',
  marketing: 'radar-presence-growth',
  research: 'research-innovation',
  security: 'security-infrastructure',
  audio: 'radar-sonic',
  creative: 'brand-creative',
  management: 'music-artist',
  finance: 'business-commercial',
  legal: 'business-commercial',
  community: 'community-relationships',
  general: 'master-intelligence-orchestration',
});

class MasterIntelligenceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'MasterIntelligenceError';
    this.code = code;
    this.status = status;
  }
}

// Business-domain keywords mapped to routing categories. The deterministic
// router in agent-routing.cjs does the actual matching; this table supplies
// the domain classification vocabulary for the intake stage.
const DOMAIN_SIGNALS = Object.freeze({
  engineering: ['code', 'build', 'debug', 'deploy', 'engineering', 'repository', 'api', 'frontend', 'backend', 'cloudflare', 'worker'],
  marketing: ['marketing', 'promotion', 'social', 'content', 'campaign', 'advertising', 'brand', 'seo', 'analytics'],
  research: ['research', 'trend', 'analysis', 'investigate', 'study', 'intelligence'],
  security: ['security', 'vulnerability', 'audit', 'threat', 'protection', 'incident'],
  audio: ['audio', 'sound', 'music', 'sonic', 'podcast', 'production', 'mastering'],
  creative: ['design', 'animation', 'video', 'image', 'creative', 'brand studio'],
  management: ['artist', 'management', 'contract', 'roster', 'booking', 'partnership'],
  finance: ['finance', 'budget', 'revenue', 'payment', 'invoice', 'business'],
  legal: ['legal', 'rights', 'contract', 'copyright', 'license', 'compliance'],
  community: ['community', 'discord', 'telegram', 'fan', 'inquiry', 'support', 'moderation'],
});

// Actions that require founder approval — the execute permission class.
// Each entry has a list of keyword phrases that trigger detection.
const CONSEQUENTIAL_ACTIONS = Object.freeze({
  publish: ['publish', 'post', 'go live'],
  send: ['send', 'email', 'message', 'notify'],
  deploy_production: ['deploy production', 'deploy to production', 'production deploy', 'ship to production'],
  merge: ['merge', 'merge into main'],
  delete_data: ['delete', 'remove data', 'drop table', 'erase', 'purge'],
  change_credentials: ['change credentials', 'rotate keys', 'update api key', 'change password'],
  change_permissions: ['change permissions', 'grant access', 'revoke access', 'update rbac', 'change roles'],
  irreversible_infrastructure: ['irreversible', 'destroy infrastructure', 'delete production', 'wipe'],
  advertising_spend: ['advertising spend', 'ad spend', 'run ads', 'buy ads', 'campaign budget'],
  financial_transaction: ['financial transaction', 'payment', 'transfer funds', 'wire money', 'purchase'],
  accept_collaboration: ['accept collaboration', 'accept partnership', 'sign contract', 'accept offer'],
});

function normalizeText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase('en-US').match(/[\p{L}\p{N}]+/gu)?.join(' ') || '';
}

function detectConsequential(text) {
  const normalized = ` ${normalizeText(text)} `;
  const tokens = new Set(normalized.trim().split(' ').filter(Boolean));
  const matched = [];
  for (const [action, phrases] of Object.entries(CONSEQUENTIAL_ACTIONS)) {
    for (const phrase of phrases) {
      const needle = normalizeText(phrase);
      if (!needle) continue;
      // Exact phrase match, OR every token of the phrase present in the
      // request. The token form closes the gap where an inserted word
      // ("deploy the website to production") would otherwise slip past the
      // approval gate.
      const phraseTokens = needle.split(' ').filter(Boolean);
      const allTokensPresent = phraseTokens.length > 1 && phraseTokens.every((t) => tokens.has(t));
      if (normalized.includes(` ${needle} `) || allTokensPresent) {
        matched.push(action);
        break;
      }
    }
  }
  return matched;
}

function classifyDomain(text) {
  const normalized = ` ${normalizeText(text)} `;
  const scores = {};
  for (const [domain, keywords] of Object.entries(DOMAIN_SIGNALS)) {
    let score = 0;
    for (const keyword of keywords) {
      const needle = normalizeText(keyword);
      if (needle && normalized.includes(` ${needle} `)) score += 1;
    }
    if (score > 0) scores[domain] = score;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  return {
    domain: ranked.length > 0 ? ranked[0][0] : 'general',
    scores,
    matched: ranked.map(([d, s]) => ({ domain: d, score: s })),
  };
}

/**
 * Create the Master Intelligence orchestrator.
 *
 * @param {object} deps
 * @param {object} deps.queue       durable task queue (task-queue.cjs)
 * @param {Function} [deps.now]     clock override for tests
 * @param {Function} [deps.router]  routing planner override for tests
 */
function createMasterIntelligence({ queue, now = () => new Date(), router = routing, workforceModule = workforce } = {}) {
  if (!queue) throw new MasterIntelligenceError('QUEUE_REQUIRED', 'A durable task queue is required');

  /**
   * Resolve the responsible department and its agents from the workforce map
   * (Phase F). Returns null when the workforce map is unavailable so intake
   * still works with the deterministic router alone (honest degradation).
   */
  function resolveWorkforce(domain, plan) {
    if (!workforceModule || typeof workforceModule.capabilityMap !== 'function') return null;
    let capability;
    try {
      capability = workforceModule.capabilityMap();
    } catch (error) {
      return { available: false, reason: `WORKFORCE_MAP_UNAVAILABLE: ${error.message}` };
    }
    const departmentId = DOMAIN_DEPARTMENTS[domain] || 'master-intelligence-orchestration';
    const department = capability.find((d) => d.id === departmentId) || null;
    if (!department) return { available: false, reason: `UNKNOWN_DEPARTMENT: ${departmentId}` };

    // Selected agents: the router's assignments, enriched with the workforce
    // profile (department, resolved skills, knowledge sources, policy).
    const selected = (plan.assignments || []).map((a) => {
      const member = department.agents.find((x) => x.id === a.agent.id) || null;
      let profile = null;
      try {
        profile = workforceModule.resolveAgentProfile(a.agent.id);
      } catch (error) {
        profile = null;
      }
      if (!profile && typeof workforceModule.resolveProfileForRoutingAgent === 'function') {
        try { profile = workforceModule.resolveProfileForRoutingAgent(a.agent.id); } catch { profile = null; }
      }
      return {
        agentId: a.agent.id,
        agentName: a.agent.name,
        inDepartment: Boolean(member),
        departmentId: profile?.department?.id || null,
        operationalHealthState: profile?.operationalHealthState || null,
        requiredSkills: (profile?.requiredSkills || []).map((s) => ({ id: s.id, name: s.name, validationStatus: s.validationStatus })),
        knowledgeSources: profile?.knowledgeSources || [],
        executionPolicy: profile?.executionPolicy || null,
        escalationRules: profile?.escalationRules || [],
        verificationCriteria: profile?.verificationCriteria || [],
      };
    });

    let mapVersion = null;
    try { mapVersion = workforceModule.loadWorkforceMap().mapVersion || null; } catch { mapVersion = null; }
    const leadInDepartment = selected.some((a) => a.inDepartment);
    const responsibleAgent = leadInDepartment
      ? selected.find((a) => a.inDepartment)
      : (department.leadAgentId ? { agentId: department.leadAgentId, agentName: department.agents.find((x) => x.id === department.leadAgentId)?.name || null, inDepartment: true, departmentId: department.id, operationalHealthState: department.agents.find((x) => x.id === department.leadAgentId)?.operationalHealthState || null } : null);

    return {
      available: true,
      mapVersion,
      responsibleAgent,
      routingNote: leadInDepartment
        ? 'Router-selected agent belongs to the responsible department.'
        : 'Router-selected agent is outside the responsible department; the department lead is recorded as the responsible agent for follow-up.',
      department: {
        id: department.id,
        name: department.name,
        leadAgentId: department.leadAgentId,
        registryDepartments: department.registryDepartments,
        responsibilities: department.responsibilities,
      },
      departmentAgents: department.agents.map((a) => ({ id: a.id, name: a.name, status: a.status, operationalHealthState: a.operationalHealthState })),
      selectedAgents: selected,
      leadAgent: department.leadAgentId
        ? (() => { try { const p = workforceModule.resolveAgentProfile(department.leadAgentId); return { agentId: p.agentId, name: p.name, status: p.status, operationalHealthState: p.operationalHealthState }; } catch { return null; } })()
        : null,
      unresolvedSkills: department.agents.flatMap((a) => (a.skills || []).filter((s) => !s.resolved).map((s) => `${a.id}:${s.id}`)),
    };
  }

  /**
   * Intake: classify an incoming request and produce an orchestration plan.
   * Does not execute anything — produces a plan and optionally enqueues tasks.
   */
  function intake(request, { workspaceId = null, projectId = null, enqueue = false, priority = 'P2' } = {}) {
    if (typeof request !== 'string' || !request.trim()) {
      throw new MasterIntelligenceError('INVALID_REQUEST', 'A non-empty request string is required');
    }
    const text = request.trim();
    const domain = classifyDomain(text);
    const consequential = detectConsequential(text);
    const requiresApproval = consequential.length > 0;

    // Route through the existing deterministic planner.
    let plan;
    try {
      plan = router.planTask(text);
    } catch (error) {
      throw new MasterIntelligenceError('ROUTING_FAILED', `Routing failed: ${error.message}`, 502);
    }

    const workforcePlan = resolveWorkforce(domain.domain, plan);

    const orchestration = {
      requestId: `req_${now().getTime()}_${Math.random().toString(36).slice(2, 8)}`,
      receivedAt: now().toISOString(),
      request: text,
      workspaceId,
      projectId,
      classification: {
        domain: domain.domain,
        domainScores: domain.scores,
        consequentialActions: consequential,
        requiresFounderApproval: requiresApproval,
      },
      routing: {
        status: plan.status,
        selectedCategory: plan.selectedCategory,
        assignments: (plan.assignments || []).map((a) => ({
          agentId: a.agent.id,
          agentName: a.agent.name,
          category: a.category,
          rationale: a.rationale,
          skillIds: a.skillIds,
        })),
        clarifyingQuestions: plan.clarifyingQuestions || [],
      },
      workforce: workforcePlan,
      approvalGate: {
        required: requiresApproval,
        reasons: requiresApproval ? [`Consequential action detected: ${consequential.join(', ')}`] : [],
        matchedSignals: consequential,
      },
      execution: {
        mode: 'plan_only',
        tasksEnqueued: [],
        note: enqueue
          ? 'Tasks enqueued to the durable queue. Execution occurs only when a worker claims them.'
          : 'Plan only. No tasks enqueued. Call with enqueue=true to persist tasks.',
      },
    };

    if (enqueue && plan.assignments && plan.assignments.length > 0) {
      for (const assignment of plan.assignments) {
        const task = queue.enqueue({
          kind: 'agent.plan',
          agentId: assignment.agent.id,
          input: { request: text, domain: domain.domain, routingRationale: assignment.rationale },
          priority,
          projectId: projectId || 'radarcharts',
          departmentId: domain.domain,
          workforceDepartmentId: workforcePlan?.available ? workforcePlan.department.id : null,
          requiresApproval,
          correlationId: orchestration.requestId,
        });
        orchestration.execution.tasksEnqueued.push({
          taskId: task.id,
          agentId: assignment.agent.id,
          status: task.status,
          requiresApproval: task.requiresApproval,
        });
      }
      orchestration.execution.mode = 'enqueued';
      orchestration.execution.note = `${orchestration.execution.tasksEnqueued.length} task(s) enqueued. Execution occurs only when a worker claims them; high-impact tasks wait at the approval gate.`;
    }

    return orchestration;
  }

  /** Look up the current status of an orchestration request by its tasks. */
  function status(requestId) {
    const tasks = queue.list().filter((t) => t.correlationId === requestId);
    if (tasks.length === 0) {
      throw new MasterIntelligenceError('REQUEST_NOT_FOUND', `No tasks found for request ${requestId}`, 404);
    }
    const counts = {};
    for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1;
    const allTerminal = tasks.every((t) => loop.isTerminal(t.status));
    return {
      requestId,
      taskCount: tasks.length,
      statusCounts: counts,
      allTerminal,
      overallStatus: allTerminal ? 'COMPLETED' : 'IN_PROGRESS',
      tasks: tasks.map((t) => ({
        taskId: t.id,
        agentId: t.agentId,
        status: t.status,
        priority: t.priority,
        requiresApproval: t.requiresApproval,
        result: t.result || null,
        verification: t.verification || null,
      })),
    };
  }

  /** List tasks awaiting founder approval across all requests. */
  function approvalQueue() {
    return queue.list({ status: 'APPROVAL_WAITING' }).map((t) => ({
      taskId: t.id,
      agentId: t.agentId,
      kind: t.kind,
      priority: t.priority,
      correlationId: t.correlationId || null,
      result: t.result || null,
      verification: t.verification || null,
      enqueuedAt: t.createdAt,
    }));
  }

  /** Founder approves a waiting task. */
  function approve(taskId, { approvedBy, note = null } = {}) {
    if (!approvedBy) throw new MasterIntelligenceError('APPROVER_REQUIRED', 'approvedBy is required');
    return queue.resolveApproval(taskId, { decision: 'APPROVE', approverId: approvedBy, reason: note });
  }

  /** Founder rejects a waiting task. */
  function reject(taskId, { rejectedBy, reason = null } = {}) {
    if (!rejectedBy) throw new MasterIntelligenceError('REJECTOR_REQUIRED', 'rejectedBy is required');
    return queue.resolveApproval(taskId, { decision: 'REJECT', approverId: rejectedBy, reason });
  }

  /** System-wide status summary for the Control Centre. */
  function systemStatus() {
    const all = queue.list();
    const counts = {};
    for (const t of all) counts[t.status] = (counts[t.status] || 0) + 1;
    return {
      at: now().toISOString(),
      totalTasks: all.length,
      statusCounts: counts,
      awaitingApproval: all.filter((t) => t.status === 'APPROVAL_WAITING').length,
      deadLetter: all.filter((t) => t.status === 'DEAD_LETTER').length,
      failed: all.filter((t) => t.status === 'FAILED').length,
    };
  }

  return { intake, status, approvalQueue, approve, reject, systemStatus, classifyDomain, detectConsequential };
}

const { BrainServiceError, createBrainService } = require('./brain-service.cjs');

module.exports = {
  MasterIntelligenceError,
  BrainServiceError,
  createBrainService,
  createMasterIntelligenceService: createBrainService,
  DOMAIN_SIGNALS,
  CONSEQUENTIAL_ACTIONS,
  classifyDomain,
  detectConsequential,
  createMasterIntelligence,
};
