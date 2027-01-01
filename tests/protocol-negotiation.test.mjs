import assert from 'node:assert/strict';
import { protocolVersionError, SUPPORTED_MCP_PROTOCOL_VERSIONS } from '../apps/mcp-server/src/auth/protocol-negotiation.ts';

const tests = [
  ['accepts an SDK-supported initialize revision', () => {
    const version = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
    assert.equal(protocolVersionError({ method: 'initialize', params: { protocolVersion: version } }), null);
  }],
  ['rejects the unverified 2026-07-28 revision explicitly', () => {
    assert.match(protocolVersionError({ method: 'initialize', params: { protocolVersion: '2026-07-28' } }), /Unsupported MCP protocol version/);
  }],
  ['rejects malformed protocol versions', () => {
    assert.match(protocolVersionError({ method: 'initialize', params: { protocolVersion: 42 } }), /Unsupported MCP protocol version/);
  }],
  ['leaves non-initialize messages to the SDK', () => {
    assert.equal(protocolVersionError({ method: 'tools/list', params: {} }), null);
  }],
];

export function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}: ${error.message}`);
    }
  }
  console.log(`Protocol negotiation tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runAllTests();
  if (result.failed) process.exit(1);
}
