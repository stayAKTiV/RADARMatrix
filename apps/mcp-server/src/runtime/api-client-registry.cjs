'use strict';

const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

class ApiClientRegistryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ApiClientRegistryError';
    this.code = code;
    this.status = status;
  }
}

function hashKey(key) {
  return createHash('sha256').update(String(key)).digest('hex');
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function required(value, field, maxLength = 300) {
  if (typeof value !== 'string' || !value.trim()) throw new ApiClientRegistryError('INVALID_INPUT', `${field} is required`);
  const result = value.trim();
  if (result.length > maxLength) throw new ApiClientRegistryError('INVALID_INPUT', `${field} is too long`);
  return result;
}

function stringList(value, field, maxItems = 64) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ApiClientRegistryError('INVALID_INPUT', `${field} must be an array`);
  return value.slice(0, maxItems).map((entry) => required(entry, `${field} entry`, 200));
}

function publicClient(client) {
  if (!client) return null;
  const { keyHash, ...safe } = client;
  return safe;
}

function createApiClientRegistry({ filePath, now = () => new Date(), id = () => randomUUID() } = {}) {
  if (!filePath) throw new ApiClientRegistryError('INVALID_PATH', 'A client registry filePath is required');
  const path = resolve(filePath);

  function empty() {
    return { schemaVersion: 1, clients: [], audit: [] };
  }

  function load() {
    if (!existsSync(path)) return empty();
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || !Array.isArray(parsed.clients) || !Array.isArray(parsed.audit)) {
      throw new ApiClientRegistryError('CORRUPT_REGISTRY', 'API client registry is malformed', 500);
    }
    return parsed;
  }

  function save(state) {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, path);
  }

  function mutate(callback) {
    const state = load();
    const result = callback(state);
    save(state);
    return result;
  }

  function audit(state, action, clientId, actor, extra = {}) {
    state.audit.push({ id: `audit_${id()}`, action, clientId, actor, at: now().toISOString(), ...extra });
  }

  function issueKey() {
    return `rmx_${randomBytes(48).toString('base64url')}`;
  }

  function register(input, { actor = 'founder' } = {}) {
    const clientName = required(input?.clientName || input?.client_name, 'clientName', 200);
    const identityType = required(input?.identityType || input?.identity_type || 'api_key', 'identityType', 100);
    const workspaceId = required(input?.workspaceId || input?.workspace_id, 'workspaceId', 200);
    const expiresAt = input?.expiresAt || input?.expires_at || null;
    if (expiresAt && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now().getTime())) {
      throw new ApiClientRegistryError('INVALID_EXPIRY', 'expiresAt must be a future ISO timestamp');
    }
    const rawKey = issueKey();
    const client = {
      clientId: `client_${id()}`,
      clientName,
      identityType,
      workspaceId,
      scopes: stringList(input?.scopes, 'scopes'),
      allowedTools: stringList(input?.allowedTools || input?.allowed_tools, 'allowedTools'),
      projectRestrictions: stringList(input?.projectRestrictions || input?.project_restrictions, 'projectRestrictions'),
      keyHash: hashKey(rawKey),
      createdAt: now().toISOString(),
      lastUsedAt: null,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      revokedAt: null,
    };
    return mutate((state) => {
      state.clients.push(client);
      audit(state, 'client_registered', client.clientId, actor);
      return { ...publicClient(client), rawKey };
    });
  }

  function findByKey(state, rawKey) {
    const hash = hashKey(required(rawKey, 'apiKey', 512));
    return state.clients.find((client) => safeEqual(client.keyHash, hash));
  }

  function authenticate(rawKey, { workspaceId = null } = {}) {
    return mutate((state) => {
      const client = findByKey(state, rawKey);
      if (!client || client.revokedAt || (client.expiresAt && new Date(client.expiresAt) <= now())) {
        throw new ApiClientRegistryError('UNAUTHENTICATED', 'API client key is invalid, expired, or revoked', 401);
      }
      if (workspaceId && client.workspaceId !== workspaceId) {
        throw new ApiClientRegistryError('WORKSPACE_FORBIDDEN', 'API client is not authorized for this workspace', 403);
      }
      client.lastUsedAt = now().toISOString();
      audit(state, 'client_authenticated', client.clientId, client.clientId);
      return publicClient(client);
    });
  }

  function get(clientId) {
    const client = load().clients.find((candidate) => candidate.clientId === clientId);
    if (!client) throw new ApiClientRegistryError('CLIENT_NOT_FOUND', `API client not found: ${clientId}`, 404);
    return publicClient(client);
  }

  function list() {
    return load().clients.map(publicClient);
  }

  function rotate(clientId, { actor = 'founder' } = {}) {
    const rawKey = issueKey();
    return mutate((state) => {
      const client = state.clients.find((candidate) => candidate.clientId === clientId);
      if (!client) throw new ApiClientRegistryError('CLIENT_NOT_FOUND', `API client not found: ${clientId}`, 404);
      client.keyHash = hashKey(rawKey);
      client.lastUsedAt = null;
      audit(state, 'client_rotated', clientId, actor);
      return { ...publicClient(client), rawKey };
    });
  }

  function revoke(clientId, { actor = 'founder' } = {}) {
    return mutate((state) => {
      const client = state.clients.find((candidate) => candidate.clientId === clientId);
      if (!client) throw new ApiClientRegistryError('CLIENT_NOT_FOUND', `API client not found: ${clientId}`, 404);
      client.revokedAt = now().toISOString();
      audit(state, 'client_revoked', clientId, actor);
      return publicClient(client);
    });
  }

  function auditLog() {
    return load().audit.map((entry) => ({ ...entry }));
  }

  return { register, authenticate, get, list, rotate, revoke, auditLog };
}

module.exports = {
  ApiClientRegistryError,
  createApiClientRegistry,
  hashKey,
};
