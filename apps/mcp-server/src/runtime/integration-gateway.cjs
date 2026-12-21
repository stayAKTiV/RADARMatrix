'use strict';

/**
 * RADARMatrix Integration Gateway — authoritative runtime
 *
 * The central gateway for every external application. Builds on the existing
 * integration-catalogue.cjs (which is the static discovery/authorization
 * record) and adds the runtime layer:
 *
 *   - Connection health checks with honest state reporting
 *   - Credential reference management (env-var NAMES only, never values)
 *   - Integration lifecycle state machine
 *   - Assignment of integrations to projects, departments and agents
 *   - Audit records for every state transition
 *
 * Design rules (deliberate, do not relax):
 *   1. A catalogue record existing is NOT proof of operational status.
 *      Connection state is UNKNOWN until a live check proves otherwise.
 *   2. Credentials are NEVER stored, logged or returned. The gateway tracks
 *      env-var names only. Raw credential values never enter this module.
 *   3. State transitions are explicit and auditable. DISCOVERED →
 *      ADAPTER_IMPLEMENTED → AUTHENTICATION_REQUIRED → AUTHENTICATED →
 *      AUTHORIZATION_REQUIRED → AUTHORIZED → CONNECTION_TESTED → AVAILABLE.
 *      DEGRADED, UNAVAILABLE, REVOKED and DISABLED are terminal/operational
 *      states reached through explicit events.
 *   4. An integration can be assigned to a project, department or agent —
 *      but assignment grants capability references, never raw credentials.
 *   5. Revocation and disconnect are auditable events. Revoked integrations
 *      cannot be used until re-authorized.
 */

const catalogue = require('./integration-catalogue.cjs');

class IntegrationGatewayError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'IntegrationGatewayError';
    this.code = code;
    this.status = status;
  }
}

// Full integration lifecycle states from the directive.
const INTEGRATION_STATES = Object.freeze([
  'DISCOVERED',
  'ADAPTER_IMPLEMENTED',
  'AUTHENTICATION_REQUIRED',
  'AUTHENTICATED',
  'AUTHORIZATION_REQUIRED',
  'AUTHORIZED',
  'CONNECTION_TESTED',
  'AVAILABLE',
  'DEGRADED',
  'UNAVAILABLE',
  'REVOKED',
  'DISABLED',
]);

// Legal state transitions.
const STATE_TRANSITIONS = Object.freeze({
  DISCOVERED: ['ADAPTER_IMPLEMENTED', 'DISABLED'],
  ADAPTER_IMPLEMENTED: ['AUTHENTICATION_REQUIRED', 'DISABLED'],
  AUTHENTICATION_REQUIRED: ['AUTHENTICATED', 'DISABLED'],
  AUTHENTICATED: ['AUTHORIZATION_REQUIRED', 'DISABLED'],
  AUTHORIZATION_REQUIRED: ['AUTHORIZED', 'DISABLED'],
  AUTHORIZED: ['CONNECTION_TESTED', 'DEGRADED', 'UNAVAILABLE', 'REVOKED', 'DISABLED'],
  CONNECTION_TESTED: ['AVAILABLE', 'DEGRADED', 'UNAVAILABLE', 'REVOKED', 'DISABLED'],
  AVAILABLE: ['DEGRADED', 'UNAVAILABLE', 'REVOKED', 'DISABLED'],
  DEGRADED: ['AVAILABLE', 'UNAVAILABLE', 'REVOKED', 'DISABLED'],
  UNAVAILABLE: ['CONNECTION_TESTED', 'DEGRADED', 'REVOKED', 'DISABLED'],
  REVOKED: ['AUTHENTICATION_REQUIRED', 'DISABLED'],
  DISABLED: ['DISCOVERED'],
});

// Map catalogue authorization/connection states to gateway lifecycle states.
function catalogueToLifecycle(record) {
  if (!record.adapterImplemented) return 'DISCOVERED';
  if (record.authorizationState === 'DENIED') return 'REVOKED';
  if (record.authorizationState !== 'AUTHORIZED_VERIFIED') return 'AUTHENTICATION_REQUIRED';
  const conn = record.connectionState || 'UNKNOWN';
  if (conn === 'AVAILABLE') return 'AVAILABLE';
  if (conn === 'UNAVAILABLE') return 'UNAVAILABLE';
  return 'AUTHORIZED';
}

function canTransition(from, to) {
  if (!INTEGRATION_STATES.includes(from) || !INTEGRATION_STATES.includes(to)) return false;
  return (STATE_TRANSITIONS[from] || []).includes(to);
}

/**
 * Create the Integration Gateway runtime.
 *
 * @param {object} deps
 * @param {object} [deps.catalogueData]  catalogue override for tests
 * @param {Function} [deps.now]          clock override for tests
 * @param {object} [deps.env]            environment override for tests (names only)
 */
function createIntegrationGateway({ catalogueData = null, now = () => new Date(), env = process.env, store = null, adapters = {}, verifyApproval = null, verifyConsent = null } = {}) {
  const cat = catalogueData || catalogue.loadCatalogue();
  const validation = catalogue.validateCatalogue(cat);
  if (!validation.valid) {
    throw new IntegrationGatewayError('CATALOGUE_INVALID', `Catalogue is invalid: ${validation.errors.join('; ')}`, 500);
  }

  // In-memory gateway state: integration id → runtime record.
  // Initialized from the catalogue; mutations are tracked in the audit log.
  const runtime = new Map();
  const auditLog = [];
  const assignments = new Map(); // integrationId → Set of { type, targetId }
  const adapterRegistry = new Map(); // integrationId → trusted server-side adapter

  function log(event) {
    const entry = { at: now().toISOString(), ...event };
    auditLog.push(entry);
    if (store && store.integrations && typeof store.integrations.appendAudit === 'function') {
      // Durable audit: persisted to D1 when a store is configured. The
      // in-memory log remains for synchronous reads; the store is the
      // production source of truth.
      Promise.resolve(store.integrations.appendAudit(entry)).catch(() => {});
    }
    return entry;
  }

  /** Persist a runtime record when a durable store is configured. */
  async function persistState(rec) {
    if (store && store.integrations && typeof store.integrations.saveState === 'function') {
      await store.integrations.saveState(rec);
    }
  }

  /** Hydrate runtime state and assignments from the durable store. */
  async function hydrate() {
    if (!store || !store.integrations) return { hydrated: false, reason: 'NO_STORE' };
    const states = await store.integrations.loadStates();
    for (const st of states) {
      const rec = runtime.get(st.id);
      if (rec) {
        rec.lifecycleState = st.lifecycleState;
        rec.connectionState = st.connectionState;
        rec.lastHealthCheck = st.lastHealthCheck;
        rec.lastHealthResult = st.lastHealthResult;
        rec.updatedAt = st.updatedAt;
      }
    }
    const saved = await store.integrations.loadAssignments();
    for (const a of saved) {
      if (!assignments.has(a.integrationId)) assignments.set(a.integrationId, new Set());
      assignments.get(a.integrationId).add({
        key: `${a.type}:${a.targetId}`, type: a.type, targetId: a.targetId,
        scopes: a.scopes, grantedBy: a.grantedBy, grantedAt: a.grantedAt, updatedAt: a.updatedAt,
      });
    }
    return { hydrated: true, states: states.length, assignments: saved.length };
  }

  function init() {
    for (const record of cat.records || []) {
      const lifecycleState = catalogueToLifecycle(record);
      runtime.set(record.id, {
        id: record.id,
        provider: record.provider,
        category: record.category,
        lifecycleState,
        adapterImplemented: record.adapterImplemented,
        adapter: record.adapter || null,
        permissionScope: record.permissionScope || 'unknown',
        supportedActions: [...(record.supportedActions || [])],
        inputSchema: record.inputSchema || null,
        outputSchema: record.outputSchema || null,
        discoveryState: record.discoveryState,
        authorizationState: record.authorizationState,
        connectionState: record.connectionState || 'UNKNOWN',
        credentialRefs: [...(record.auth?.envVars || [])],
        executionReady: false,
        executionReason: 'NO_ADAPTER_REGISTERED',
        executableActions: [],
        rateLimits: record.rateLimits || null,
        lastHealthCheck: null,
        lastHealthResult: null,
        createdAt: now().toISOString(),
        updatedAt: now().toISOString(),
      });
    }
    log({ event: 'gateway_initialized', recordCount: runtime.size });
  }
  init();

  function getRecord(id) {
    const rec = runtime.get(id);
    if (!rec) throw new IntegrationGatewayError('UNKNOWN_INTEGRATION', `Unknown integration: ${id}`, 404);
    return rec;
  }

  /**
   * Register trusted server-side code for one integration. Catalogue metadata
   * alone never creates an executable adapter.
   */
  function registerAdapter(id, adapter) {
    const rec = getRecord(id);
    if (rec.adapterImplemented !== true || !rec.adapter) {
      throw new IntegrationGatewayError('ADAPTER_NOT_IMPLEMENTED', 'Catalogue does not declare an implemented adapter for this integration', 409);
    }
    if (!adapter || typeof adapter.execute !== 'function' || !Array.isArray(adapter.actions)) {
      throw new IntegrationGatewayError('INVALID_ADAPTER', 'Adapter must provide an actions array and execute function');
    }
    const unknown = adapter.actions.filter((action) => !rec.supportedActions.includes(action));
    if (unknown.length) {
      throw new IntegrationGatewayError('UNDECLARED_ACTION', `Adapter declares actions absent from the catalogue: ${unknown.join(', ')}`);
    }
    const writeActions = adapter.writeActions || [];
    if (writeActions.some((action) => !adapter.actions.includes(action))) {
      throw new IntegrationGatewayError('INVALID_ACTION_POLICY', 'writeActions must be a subset of registered adapter actions');
    }
    const consentActions = adapter.consentActions || [];
    if (consentActions.some((action) => !adapter.actions.includes(action))) {
      throw new IntegrationGatewayError('INVALID_ACTION_POLICY', 'consentActions must be a subset of registered adapter actions');
    }
    const requiredScopes = adapter.requiredScopes || {};
    if (Object.entries(requiredScopes).some(([action, scopes]) => !adapter.actions.includes(action) || !Array.isArray(scopes) || scopes.some((scope) => typeof scope !== 'string' || !scope))) {
      throw new IntegrationGatewayError('INVALID_ACTION_POLICY', 'requiredScopes must map registered actions to arrays of scope names');
    }
    adapterRegistry.set(id, adapter);
    rec.writeActions = [...writeActions];
    rec.consentActions = [...consentActions];
    rec.requiredScopes = Object.fromEntries(Object.entries(requiredScopes).map(([action, scopes]) => [action, [...scopes]]));
    rec.approvalReady = typeof verifyApproval === 'function';
    rec.consentReady = typeof verifyConsent === 'function';
    rec.executionReady = true;
    rec.executionReason = null;
    rec.executableActions = [...adapter.actions];
    rec.updatedAt = now().toISOString();
    log({ event: 'adapter_registered', integrationId: id, actions: [...adapter.actions] });
    return { id, executionReady: true, actions: [...adapter.actions] };
  }

  for (const [integrationId, adapter] of Object.entries(adapters || {})) {
    registerAdapter(integrationId, adapter);
  }

  /**
   * Dispatch only a declared action through registered trusted server code.
   * Provider state, live connection, assignment scopes and write approvals are
   * checked here; the caller cannot supply credentials or an actor identity.
   */
  async function executeAction(id, action, input = {}, authority = {}) {
    const rec = getRecord(id);
    const adapter = adapterRegistry.get(id);
    if (!adapter || rec.executionReady !== true) {
      throw new IntegrationGatewayError('ADAPTER_NOT_REGISTERED', 'No trusted execution adapter is registered for this integration', 503);
    }
    if (!adapter.actions.includes(action) || !rec.supportedActions.includes(action)) {
      throw new IntegrationGatewayError('ACTION_NOT_SUPPORTED', `Action is not registered for ${id}: ${action}`, 404);
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new IntegrationGatewayError('INVALID_ACTION_INPUT', 'Action input must be a JSON object', 400);
    }
    if (rec.authorizationState !== 'AUTHORIZED_VERIFIED') {
      throw new IntegrationGatewayError('AUTHORIZATION_UNVERIFIED', 'Integration authorization is not verified', 403);
    }
    if (rec.connectionState !== 'AVAILABLE' || rec.lifecycleState !== 'AVAILABLE') {
      throw new IntegrationGatewayError('INTEGRATION_NOT_AVAILABLE', 'Integration has no verified available connection', 503);
    }
    const access = checkAccess(id, { type: authority.type, targetId: authority.targetId });
    if (!access.allowed) throw new IntegrationGatewayError('ASSIGNMENT_REQUIRED', access.reason, 403);
    const requiredScopes = (adapter.requiredScopes && adapter.requiredScopes[action]) || [];
    const grantedScopes = access.assignment.scopes || [];
    const missingScopes = requiredScopes.filter((scope) => !grantedScopes.includes(scope));
    if (missingScopes.length) {
      throw new IntegrationGatewayError('SCOPE_DENIED', `Missing integration scopes: ${missingScopes.join(', ')}`, 403);
    }
    if (typeof adapter.validateInput === 'function') {
      const validation = await adapter.validateInput(action, input);
      if (validation !== true) throw new IntegrationGatewayError('INVALID_ACTION_INPUT', typeof validation === 'string' ? validation : 'Action input failed adapter validation', 400);
    }
    const writeActions = adapter.writeActions || [];
    if (writeActions.includes(action)) {
      if (typeof verifyApproval !== 'function' || typeof authority.approvalToken !== 'string' || !authority.approvalToken) {
        throw new IntegrationGatewayError('APPROVAL_REQUIRED', 'A server-verifiable, scoped approval token is required for this write action', 428);
      }
      const approval = await verifyApproval(authority.approvalToken, {
        integrationId: id, action, actorId: authority.actorId || 'founder',
        assignment: { type: access.assignment.type, targetId: access.assignment.targetId },
      });
      if (approval?.valid !== true) throw new IntegrationGatewayError('APPROVAL_INVALID', 'The approval token is invalid, expired, or out of scope', 403);
    }
    if ((adapter.consentActions || []).includes(action)) {
      if (typeof verifyConsent !== 'function' || typeof authority.consentToken !== 'string' || !authority.consentToken) {
        throw new IntegrationGatewayError('CONSENT_REQUIRED', 'A server-verifiable consent token is required for this action', 428);
      }
      const consent = await verifyConsent(authority.consentToken, {
        integrationId: id, action, actorId: authority.actorId || 'founder',
        assignment: { type: access.assignment.type, targetId: access.assignment.targetId },
      });
      if (consent?.valid !== true) throw new IntegrationGatewayError('CONSENT_INVALID', 'The consent token is invalid, expired, or out of scope', 403);
    }

    const requestId = `int_${require('node:crypto').randomUUID()}`;
    const context = {
      requestId,
      integrationId: id,
      action,
      actorId: authority.actorId || 'founder',
      assignment: { type: access.assignment.type, targetId: access.assignment.targetId, scopes: [...grantedScopes] },
      credentialRefs: [...(rec.credentialRefs || [])],
    };
    try {
      const result = await adapter.execute(action, input, context);
      log({ event: 'action_executed', requestId, integrationId: id, action, actor: context.actorId, success: true });
      return { requestId, integrationId: id, action, result };
    } catch (error) {
      log({ event: 'action_failed', requestId, integrationId: id, action, actor: context.actorId, success: false, errorCode: error?.code || 'ADAPTER_EXECUTION_FAILED' });
      throw new IntegrationGatewayError('ADAPTER_EXECUTION_FAILED', 'The integration adapter failed to execute the action', 502);
    }
  }

  function list({ category = null, state = null } = {}) {
    let records = [...runtime.values()];
    if (category) records = records.filter((r) => r.category === category);
    if (state) records = records.filter((r) => r.lifecycleState === state);
    return records.map((r) => ({ ...r, assignments: [...(assignments.get(r.id) || [])] }));
  }

  /**
   * Transition an integration to a new lifecycle state.
   * Validates the transition is legal and records an audit event.
   */
  function transition(id, to, { reason = null, actor = 'system' } = {}) {
    const rec = getRecord(id);
    if (!canTransition(rec.lifecycleState, to)) {
      throw new IntegrationGatewayError(
        'INVALID_TRANSITION',
        `Cannot transition ${id} from ${rec.lifecycleState} to ${to}`,
      );
    }
    const from = rec.lifecycleState;
    rec.lifecycleState = to;
    rec.updatedAt = now().toISOString();
    log({ event: 'state_transition', integrationId: id, from, to, reason, actor });
    if (store) return persistState(rec).then(() => ({ ...rec }));
    return { ...rec };
  }

  /**
   * Record a live connection health check. Updates connection state honestly:
   * AVAILABLE only when the check actually passed.
   */
  function recordHealthCheck(id, { available, latencyMs = null, detail = null } = {}) {
    const rec = getRecord(id);
    const previous = rec.connectionState;
    rec.connectionState = available === true ? 'AVAILABLE' : 'UNAVAILABLE';
    rec.lastHealthCheck = now().toISOString();
    rec.lastHealthResult = { available: available === true, latencyMs, detail };
    rec.updatedAt = now().toISOString();

    // Reflect in lifecycle state.
    if (available === true && ['AUTHORIZED', 'CONNECTION_TESTED', 'UNAVAILABLE', 'DEGRADED'].includes(rec.lifecycleState)) {
      if (canTransition(rec.lifecycleState, 'CONNECTION_TESTED')) transition(id, 'CONNECTION_TESTED', { reason: 'health check passed', actor: 'health-check' });
      if (canTransition(rec.lifecycleState, 'AVAILABLE')) transition(id, 'AVAILABLE', { reason: 'health check passed', actor: 'health-check' });
    } else if (available === false && ['AVAILABLE', 'CONNECTION_TESTED'].includes(rec.lifecycleState)) {
      if (canTransition(rec.lifecycleState, 'UNAVAILABLE')) transition(id, 'UNAVAILABLE', { reason: 'health check failed', actor: 'health-check' });
    }

    log({ event: 'health_check', integrationId: id, available: available === true, previousConnectionState: previous, newConnectionState: rec.connectionState, latencyMs });
    if (store) return persistState(rec).then(() => ({ ...rec }));
    return { ...rec };
  }

  /**
   * Assign an integration to a project, department or agent.
   * Grants a capability reference — never raw credentials.
   */
  function assign(id, { type, targetId, grantedBy = 'system', scopes = [] } = {}) {
    const rec = getRecord(id);
    if (!['project', 'department', 'agent'].includes(type)) {
      throw new IntegrationGatewayError('INVALID_ASSIGNMENT_TYPE', 'type must be project, department or agent');
    }
    if (!targetId) throw new IntegrationGatewayError('TARGET_REQUIRED', 'targetId is required');
    if (rec.lifecycleState === 'REVOKED' || rec.lifecycleState === 'DISABLED') {
      throw new IntegrationGatewayError('INTEGRATION_NOT_USABLE', `Integration ${id} is ${rec.lifecycleState} and cannot be assigned`, 409);
    }
    if (!assignments.has(id)) assignments.set(id, new Set());
    const key = `${type}:${targetId}`;
    const existing = [...assignments.get(id)].find((a) => a.key === key);
    if (existing) {
      existing.scopes = [...new Set([...existing.scopes, ...scopes])];
      existing.updatedAt = now().toISOString();
    } else {
      assignments.get(id).add({
        key,
        type,
        targetId,
        scopes: [...new Set(scopes)],
        grantedBy,
        grantedAt: now().toISOString(),
        updatedAt: now().toISOString(),
      });
    }
    log({ event: 'assignment_granted', integrationId: id, type, targetId, scopes, grantedBy });
    const result = { integrationId: id, type, targetId, scopes, grantedBy, grantedAt: now().toISOString() };
    if (store && store.integrations && typeof store.integrations.saveAssignment === 'function') {
      return store.integrations.saveAssignment(result).then(() => result);
    }
    return result;
  }

  /** Revoke an assignment. */
  function unassign(id, { type, targetId, revokedBy = 'system' } = {}) {
    getRecord(id);
    const key = `${type}:${targetId}`;
    const set = assignments.get(id);
    if (!set) throw new IntegrationGatewayError('NO_ASSIGNMENTS', `Integration ${id} has no assignments`);
    const found = [...set].find((a) => a.key === key);
    if (!found) throw new IntegrationGatewayError('ASSIGNMENT_NOT_FOUND', `No ${type}:${targetId} assignment on ${id}`, 404);
    set.delete(found);
    log({ event: 'assignment_revoked', integrationId: id, type, targetId, revokedBy });
    const result = { integrationId: id, type, targetId, revokedBy, revokedAt: now().toISOString() };
    if (store && store.integrations && typeof store.integrations.deleteAssignment === 'function') {
      return store.integrations.deleteAssignment(id, type, targetId).then(() => result);
    }
    return result;
  }

  /** List assignments for an integration, or all assignments for a target. */
  function listAssignments({ integrationId = null, type = null, targetId = null } = {}) {
    const result = [];
    if (integrationId) {
      const set = assignments.get(integrationId) || new Set();
      for (const a of set) {
        if (type && a.type !== type) continue;
        if (targetId && a.targetId !== targetId) continue;
        result.push({ integrationId, ...a });
      }
    } else {
      for (const [id, set] of assignments) {
        for (const a of set) {
          if (type && a.type !== type) continue;
          if (targetId && a.targetId !== targetId) continue;
          result.push({ integrationId: id, ...a });
        }
      }
    }
    return result;
  }

  /**
   * Check whether an agent/project/department may use an integration.
   * Returns the assignment and scopes if granted, null otherwise.
   */
  function checkAccess(id, { type, targetId } = {}) {
    const rec = getRecord(id);
    if (rec.lifecycleState === 'REVOKED' || rec.lifecycleState === 'DISABLED' || rec.lifecycleState === 'UNAVAILABLE') {
      return { allowed: false, reason: `integration_${rec.lifecycleState.toLowerCase()}` };
    }
    if (rec.lifecycleState !== 'AVAILABLE') {
      return { allowed: false, reason: `integration_not_available (${rec.lifecycleState})` };
    }
    const key = `${type}:${targetId}`;
    const set = assignments.get(id) || new Set();
    const found = [...set].find((a) => a.key === key);
    if (!found) return { allowed: false, reason: 'no_assignment' };
    return { allowed: true, assignment: found, credentialRefs: rec.credentialRefs, supportedActions: rec.supportedActions };
  }

  /** Revoke an integration (terminal action — requires re-authentication). */
  function revoke(id, { reason = null, revokedBy = 'founder' } = {}) {
    const rec = getRecord(id);
    if (!canTransition(rec.lifecycleState, 'REVOKED')) {
      throw new IntegrationGatewayError('INVALID_TRANSITION', `Cannot revoke ${id} from ${rec.lifecycleState}`);
    }
    // Remove all assignments on revocation.
    assignments.delete(id);
    if (store && store.integrations && typeof store.integrations.deleteAssignmentsFor === 'function') {
      Promise.resolve(store.integrations.deleteAssignmentsFor(id)).catch(() => {});
    }
    transition(id, 'REVOKED', { reason, actor: revokedBy });
    log({ event: 'integration_revoked', integrationId: id, reason, revokedBy });
    return { ...getRecord(id) };
  }

  /** Disable an integration. */
  function disable(id, { reason = null, disabledBy = 'founder' } = {}) {
    const rec = getRecord(id);
    if (!canTransition(rec.lifecycleState, 'DISABLED')) {
      throw new IntegrationGatewayError('INVALID_TRANSITION', `Cannot disable ${id} from ${rec.lifecycleState}`);
    }
    transition(id, 'DISABLED', { reason, actor: disabledBy });
    log({ event: 'integration_disabled', integrationId: id, reason, disabledBy });
    return { ...getRecord(id) };
  }

  /** Re-enable a disabled integration (returns to DISCOVERED). */
  function enable(id, { enabledBy = 'founder' } = {}) {
    const rec = getRecord(id);
    if (rec.lifecycleState !== 'DISABLED') {
      throw new IntegrationGatewayError('INVALID_STATE', `Integration ${id} is not DISABLED (currently ${rec.lifecycleState})`);
    }
    transition(id, 'DISCOVERED', { reason: 're-enabled', actor: enabledBy });
    log({ event: 'integration_enabled', integrationId: id, enabledBy });
    return { ...getRecord(id) };
  }

  function audit({ integrationId = null, event = null } = {}) {
    let entries = auditLog.slice();
    if (integrationId) entries = entries.filter((e) => e.integrationId === integrationId);
    if (event) entries = entries.filter((e) => e.event === event);
    return entries;
  }

  function summary() {
    const counts = {};
    for (const rec of runtime.values()) counts[rec.lifecycleState] = (counts[rec.lifecycleState] || 0) + 1;
    return {
      at: now().toISOString(),
      totalIntegrations: runtime.size,
      stateCounts: counts,
      totalAssignments: [...assignments.values()].reduce((sum, s) => sum + s.size, 0),
      auditEventCount: auditLog.length,
    };
  }

  return {
    list,
    getRecord,
    registerAdapter,
    executeAction,
    hydrate,
    transition,
    recordHealthCheck,
    assign,
    unassign,
    listAssignments,
    checkAccess,
    revoke,
    disable,
    enable,
    audit,
    summary,
    INTEGRATION_STATES,
    STATE_TRANSITIONS,
  };
}

module.exports = {
  IntegrationGatewayError,
  INTEGRATION_STATES,
  STATE_TRANSITIONS,
  catalogueToLifecycle,
  canTransition,
  createIntegrationGateway,
};
