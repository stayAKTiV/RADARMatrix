/**
 * RADARMatrix governed tool-approval store.
 *
 * RADARMatrix is the authority for tool governance: a write tool such as
 * `radar.browser_automation` is never executed by the Matrix API itself. The
 * API validates the request against the tool contract, records an approval
 * request, and only after an explicit approval does it hand the approved
 * action back to the execution environment (the reCODE workstation browser
 * adapter) which performs it and reports the outcome here.
 *
 * State is in-memory and bounded, and — when a `dataDir` is supplied —
 * persisted to a JSON snapshot written atomically (temp file + rename), the
 * same convention used by the durable memory store. A corrupt snapshot fails
 * closed (throws) rather than silently starting empty.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MAX_RECORDS = 500;
const DEFAULT_TTL_MS = 10 * 60 * 1000;

/** Tools that require an explicit approval before execution. */
export const APPROVAL_GATED_TOOLS = new Set(['radar.browser_automation']);

/** Allowed actions per tool, mirroring chatgpt-app-contract.ts. */
export const TOOL_ACTIONS = {
  'radar.browser_automation': [
    'browser.tabs.list',
    'browser.tab.open',
    'browser.navigate',
    'browser.screenshot',
    'browser.evaluate',
  ],
};

export class ToolApprovalError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ToolApprovalError';
    this.code = code;
    this.status = status;
  }
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate a tool request against the contract. Returns the normalized params
 * or throws a ToolApprovalError. Never invents a field the caller did not send.
 */
export function validateToolRequest(tool, params = {}) {
  if (typeof tool !== 'string' || !tool) {
    throw new ToolApprovalError('INVALID_TOOL', 'tool is required', 400);
  }
  const actions = TOOL_ACTIONS[tool];
  if (!actions) {
    throw new ToolApprovalError('UNKNOWN_TOOL', `Unknown tool: ${tool}`, 404);
  }
  const action = params.action;
  if (typeof action !== 'string' || !actions.includes(action)) {
    throw new ToolApprovalError(
      'INVALID_ACTION',
      `action must be one of: ${actions.join(', ')}`,
      400,
    );
  }
  const normalized = { action };
  if (action === 'browser.tab.open' || action === 'browser.navigate') {
    if (!isHttpUrl(params.url)) {
      throw new ToolApprovalError('INVALID_URL', 'url must be an http(s) URL', 400);
    }
    normalized.url = params.url;
  }
  if (action === 'browser.navigate' || action === 'browser.screenshot' || action === 'browser.evaluate') {
    if (typeof params.tabId !== 'string' || !params.tabId.trim()) {
      throw new ToolApprovalError('INVALID_TAB', 'tabId is required for this action', 400);
    }
    normalized.tabId = params.tabId;
  }
  if (action === 'browser.evaluate') {
    if (typeof params.expression !== 'string' || !params.expression.trim()) {
      throw new ToolApprovalError('INVALID_EXPRESSION', 'expression is required', 400);
    }
    if (params.expression.length > 4000) {
      throw new ToolApprovalError('INVALID_EXPRESSION', 'expression is too long', 400);
    }
    normalized.expression = params.expression;
  }
  return normalized;
}

export function createToolApprovalStore({ now = () => Date.now(), ttlMs = DEFAULT_TTL_MS, dataDir = null } = {}) {
  const records = new Map();
  const snapshotFile = dataDir ? resolve(dataDir, 'tool-approvals.json') : null;

  function writeSnapshot() {
    if (!snapshotFile) return;
    mkdirSync(resolve(snapshotFile, '..'), { recursive: true });
    const temporary = `${snapshotFile}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ schemaVersion: 1, records: [...records.values()] }, null, 2),
      'utf8',
    );
    renameSync(temporary, snapshotFile);
  }

  function loadSnapshot() {
    if (!snapshotFile || !existsSync(snapshotFile)) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(snapshotFile, 'utf8'));
    } catch (error) {
      throw new ToolApprovalError(
        'CORRUPT_APPROVAL_SNAPSHOT',
        `Tool approval snapshot is not valid JSON: ${error.message}`,
        500,
      );
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
      throw new ToolApprovalError('CORRUPT_APPROVAL_SNAPSHOT', 'Tool approval snapshot is malformed', 500);
    }
    if ((parsed.schemaVersion ?? 0) > 1) {
      throw new ToolApprovalError(
        'UNSUPPORTED_APPROVAL_SCHEMA',
        `Tool approval snapshot schemaVersion ${parsed.schemaVersion} is newer than supported 1`,
        500,
      );
    }
    for (const record of parsed.records) {
      if (record && typeof record.id === 'string') records.set(record.id, record);
    }
  }

  loadSnapshot();

  function prune() {
    if (records.size <= MAX_RECORDS) return;
    const oldest = [...records.values()].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    for (const record of oldest.slice(0, records.size - MAX_RECORDS)) records.delete(record.id);
  }

  function expire(record) {
    if (record.status === 'pending' && Date.parse(record.expiresAt) < now()) {
      record.status = 'expired';
    }
    return record;
  }

  function request({ tool, params, workspaceId, requestedBy = 'founder' }) {
    const normalized = validateToolRequest(tool, params);
    const createdAt = now();
    const record = {
      id: `approval_${randomUUID()}`,
      tool,
      action: normalized.action,
      params: normalized,
      workspaceId: workspaceId || null,
      requestedBy,
      status: APPROVAL_GATED_TOOLS.has(tool) ? 'pending' : 'approved',
      approvalRequired: APPROVAL_GATED_TOOLS.has(tool),
      requestedAt: new Date(createdAt).toISOString(),
      expiresAt: new Date(createdAt + ttlMs).toISOString(),
      decidedAt: null,
      decidedBy: null,
      execution: null,
    };
    records.set(record.id, record);
    prune();
    writeSnapshot();
    return record;
  }

  function get(id) {
    const record = records.get(id);
    return record ? expire(record) : null;
  }

  function list(limit = 100) {
    return [...records.values()]
      .map(expire)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
      .slice(0, limit);
  }

  function decide(id, { decision, approverId }) {
    const record = records.get(id);
    if (!record) throw new ToolApprovalError('APPROVAL_NOT_FOUND', 'Approval not found', 404);
    expire(record);
    if (record.status !== 'pending') {
      throw new ToolApprovalError(
        'APPROVAL_NOT_PENDING',
        `Approval is ${record.status} and cannot be decided`,
        409,
      );
    }
    if (decision !== 'approve' && decision !== 'deny') {
      throw new ToolApprovalError('INVALID_DECISION', 'decision must be approve or deny', 400);
    }
    if (typeof approverId !== 'string' || !approverId.trim()) {
      throw new ToolApprovalError('APPROVER_REQUIRED', 'An approver identity is required', 403);
    }
    record.status = decision === 'approve' ? 'approved' : 'denied';
    record.decidedAt = new Date(now()).toISOString();
    record.decidedBy = approverId;
    writeSnapshot();
    return record;
  }

  function complete(id, { ok, summary, error }) {
    const record = records.get(id);
    if (!record) throw new ToolApprovalError('APPROVAL_NOT_FOUND', 'Approval not found', 404);
    if (record.execution) {
      throw new ToolApprovalError('ALREADY_COMPLETED', 'This approval was already completed', 409);
    }
    if (record.status !== 'approved') {
      throw new ToolApprovalError(
        'APPROVAL_NOT_APPROVED',
        `Only an approved request can be completed (status: ${record.status})`,
        409,
      );
    }
    record.execution = {
      ok: ok === true,
      summary: typeof summary === 'string' ? summary.slice(0, 2000) : null,
      error: typeof error === 'string' ? error.slice(0, 2000) : null,
      completedAt: new Date(now()).toISOString(),
    };
    record.status = ok === true ? 'executed' : 'failed';
    writeSnapshot();
    return record;
  }

  return { request, get, list, decide, complete, snapshotFile };
}
