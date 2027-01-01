'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

class ExecutionManifestError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ExecutionManifestError';
    this.code = code;
    this.status = status;
  }
}

function createExecutionManifest({
  manifestPath = resolve(__dirname, '../../../agent-skills/execution-manifest.json'),
  agentRegistryPath = resolve(__dirname, '../../../agent-skills/agent-registry.json'),
} = {}) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const registry = JSON.parse(readFileSync(agentRegistryPath, 'utf8'));
  const agents = new Map((registry.agents || []).map((agent) => [agent.id, agent]));
  const records = new Map();

  for (const record of manifest.agents || []) {
    if (!record || typeof record.agentId !== 'string' || !agents.has(record.agentId)) {
      throw new ExecutionManifestError('UNKNOWN_AGENT', `Execution manifest references an unknown agent: ${record?.agentId}`, 500);
    }
    if (!Array.isArray(record.toolGrants) || !Array.isArray(record.capabilityDeclarations)) {
      throw new ExecutionManifestError('INVALID_MANIFEST', `Invalid execution manifest entry: ${record.agentId}`, 500);
    }
    if (record.executionEnabled === true && (record.capability === 'plan_only' || record.toolGrants.length === 0)) {
      throw new ExecutionManifestError('EXECUTION_GRANT_REQUIRED', `Execution requires explicit capability and tool grants: ${record.agentId}`, 500);
    }
    records.set(record.agentId, {
      ...record,
      operational: record.executionEnabled === true,
      registryStatus: agents.get(record.agentId).status,
    });
  }

  return {
    manifestVersion: manifest.manifestVersion,
    defaultCapability: manifest.defaultCapability || 'plan_only',
    list() {
      return [...records.values()].map((record) => ({ ...record, toolGrants: [...record.toolGrants], capabilityDeclarations: [...record.capabilityDeclarations] }));
    },
    get(agentId) {
      const record = records.get(agentId);
      if (!record) throw new ExecutionManifestError('AGENT_NOT_IN_MANIFEST', `Agent is not in the execution manifest: ${agentId}`, 404);
      return { ...record, toolGrants: [...record.toolGrants], capabilityDeclarations: [...record.capabilityDeclarations] };
    },
    assertExecutionAllowed(agentId, tool) {
      const record = records.get(agentId);
      if (!record || record.executionEnabled !== true || !record.toolGrants.includes(tool)) {
        throw new ExecutionManifestError('EXECUTION_DENIED', `Agent ${agentId} is not granted execution tool ${tool}`, 403);
      }
      return true;
    },
  };
}

module.exports = {
  ExecutionManifestError,
  createExecutionManifest,
};
