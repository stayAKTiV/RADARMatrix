'use strict';

/**
 * RADARMatrix Integration Catalogue and Adapter Registry
 *
 * Reads apps/agent-skills/integration-catalogue.json and exposes the
 * governed integration model:
 *
 *   - discovery is separate from authorization and from connection state;
 *   - a record existing in the catalogue is NOT proof that a provider is
 *     authorized or reachable;
 *   - isOperational() is true ONLY when the adapter is implemented, discovery
 *     is complete, authorization is AUTHORIZED_VERIFIED and connection is
 *     AVAILABLE;
 *   - connectionState defaults to UNKNOWN when not explicitly supplied by a
 *     live check — never assumed AVAILABLE.
 *
 * The catalogue stores environment-variable NAMES only, never credential
 * values. This module never reads process.env into output and never prints
 * credential values.
 */

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// Lazy: __dirname does not exist in the Worker bundle; the Worker injects
// the bundled integration catalogue instead of reading the file.
function cataloguePath() {
  return resolve(__dirname, '../../../agent-skills/integration-catalogue.json');
}

const REQUIRED_RECORD_FIELDS = [
  'id', 'provider', 'category', 'discoveryState', 'adapterImplemented', 'adapter',
  'supportedActions', 'inputSchema', 'outputSchema', 'auth', 'permissionScope',
  'authorizationState', 'connectionState', 'errorHandling', 'rateLimits', 'testCoverage',
];

const DISCOVERY_STATES = ['DISCOVERED', 'DISCOVERED_ONLY', 'NOT_IMPLEMENTED'];
const AUTHORIZATION_STATES = ['UNAUTHORIZED_UNVERIFIED', 'AUTHORIZED_VERIFIED', 'DENIED'];
const CONNECTION_STATES = ['UNKNOWN', 'AVAILABLE', 'UNAVAILABLE'];

class IntegrationCatalogueError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'IntegrationCatalogueError';
    this.code = code;
    this.status = status;
  }
}

function loadCatalogue(path = cataloguePath()) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function validateRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object') return ['record must be an object'];
  for (const field of REQUIRED_RECORD_FIELDS) {
    if (!(field in record)) errors.push(`missing required field: ${field}`);
  }
  if (typeof record.id !== 'string' || !/^[a-z0-9_]+$/.test(record.id)) errors.push('id must be lowercase snake_case');
  if (!DISCOVERY_STATES.includes(record.discoveryState)) errors.push(`unknown discoveryState: ${record.discoveryState}`);
  if (!AUTHORIZATION_STATES.includes(record.authorizationState)) errors.push(`unknown authorizationState: ${record.authorizationState}`);
  if (!CONNECTION_STATES.includes(record.connectionState)) errors.push(`unknown connectionState: ${record.connectionState}`);
  if (!Array.isArray(record.supportedActions)) errors.push('supportedActions must be an array');
  if (!record.auth || typeof record.auth !== 'object') errors.push('auth must be an object');
  else if (!Array.isArray(record.auth.envVars)) errors.push('auth.envVars must be an array of env-var names');
  if (record.auth && Array.isArray(record.auth.envVars)) {
    for (const name of record.auth.envVars) {
      if (typeof name !== 'string' || !/^[A-Z0-9_]+$/.test(name)) errors.push(`auth.envVars entry must be an env-var NAME (uppercase), got: ${name}`);
    }
  }
  if (!Array.isArray(record.testCoverage)) errors.push('testCoverage must be an array');
  return errors;
}

function validateCatalogue(catalogue = loadCatalogue()) {
  const errors = [];
  const seen = new Set();
  const categoryIds = new Set((catalogue.categories || []).map((c) => c.id));
  for (const record of catalogue.records || []) {
    if (seen.has(record.id)) errors.push(`duplicate integration id: ${record.id}`);
    seen.add(record.id);
    for (const e of validateRecord(record)) errors.push(`${record.id}: ${e}`);
    if (!categoryIds.has(record.category)) errors.push(`${record.id}: unknown category ${record.category}`);
  }
  return { valid: errors.length === 0, errors, recordCount: (catalogue.records || []).length };
}

function getRecord(id, catalogue = loadCatalogue()) {
  const record = (catalogue.records || []).find((r) => r.id === id);
  if (!record) throw new IntegrationCatalogueError('UNKNOWN_INTEGRATION', `Unknown integration: ${id}`, 404);
  return record;
}

function recordsByCategory(category, catalogue = loadCatalogue()) {
  return (catalogue.records || []).filter((r) => r.category === category);
}

function categoriesCovered(catalogue = loadCatalogue()) {
  const present = new Set((catalogue.records || []).map((r) => r.category));
  return (catalogue.categories || []).map((c) => ({ id: c.id, label: c.label, covered: present.has(c.id) }));
}

/**
 * A live connection check may override the catalogue's declared connection
 * state. If no live check is supplied, connection stays UNKNOWN (never
 * assumed AVAILABLE).
 */
function effectiveConnectionState(record, liveCheck) {
  if (!liveCheck) return record.connectionState || 'UNKNOWN';
  if (liveCheck.available === true) return 'AVAILABLE';
  return 'UNAVAILABLE';
}

/**
 * Operational = adapter implemented AND discovered AND authorized-verified
 * AND connection AVAILABLE. Anything else is not operational.
 */
function isOperational(record, liveCheck) {
  if (!record.adapterImplemented) return false;
  if (record.discoveryState === 'NOT_IMPLEMENTED') return false;
  if (record.authorizationState !== 'AUTHORIZED_VERIFIED') return false;
  const conn = effectiveConnectionState(record, liveCheck);
  return conn === 'AVAILABLE';
}

/** Human-readable availability explanation for an integration record. */
function availabilityReport(record, liveCheck) {
  const conn = effectiveConnectionState(record, liveCheck);
  const reasons = [];
  if (!record.adapterImplemented) reasons.push('adapter_not_implemented');
  if (record.grantedState === 'DENIED') reasons.push('denied');
  if (record.authorizationState !== 'AUTHORIZED_VERIFIED') reasons.push('authorization_unverified');
  if (conn !== 'AVAILABLE') reasons.push(conn === 'UNKNOWN' ? 'connection_unknown' : 'connection_unavailable');
  return {
    id: record.id,
    operational: isOperational(record, liveCheck),
    discoveryState: record.discoveryState,
    authorizationState: record.authorizationState,
    connectionState: conn,
    reasons,
  };
}

module.exports = {
  IntegrationCatalogueError,
  REQUIRED_RECORD_FIELDS,
  DISCOVERY_STATES,
  AUTHORIZATION_STATES,
  CONNECTION_STATES,
  loadCatalogue,
  validateRecord,
  validateCatalogue,
  getRecord,
  recordsByCategory,
  categoriesCovered,
  effectiveConnectionState,
  isOperational,
  availabilityReport,
};
