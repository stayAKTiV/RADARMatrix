'use strict';

const { ChannelError } = require('./channel-contract.cjs');

function createChannelRegistry(adapters = []) {
  const registry = new Map();
  function register(adapter) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id) throw new ChannelError('INVALID_ADAPTER', 'Channel adapter requires an id');
    if (registry.has(adapter.id)) throw new ChannelError('DUPLICATE_ADAPTER', `Channel adapter already registered: ${adapter.id}`);
    registry.set(adapter.id, adapter);
    return adapter;
  }
  for (const adapter of adapters) register(adapter);
  return {
    register,
    get(id) {
      const adapter = registry.get(id);
      if (!adapter) throw new ChannelError('UNKNOWN_CHANNEL', `Unknown channel: ${id}`, 404);
      return adapter;
    },
    list() {
      return [...registry.values()].map((adapter) => ({
        id: adapter.id,
        capabilities: adapter.capabilities || [],
        health: typeof adapter.health === 'function' ? adapter.health() : { configured: false, connectionState: 'UNKNOWN' },
      }));
    },
    ids() {
      return [...registry.keys()];
    },
  };
}

module.exports = { createChannelRegistry };
