'use strict';

const { ChannelError } = require('../channel-contract.cjs');

function createAppleAdapter() {
  const blocked = () => {
    throw new ChannelError('BLOCKED', 'iMessage has no legitimate cloud API here; Apple Messages for Business eligibility or a user-controlled Apple-device bridge is required', 501);
  };
  return {
    id: 'apple',
    capabilities: [],
    verifyWebhook: blocked,
    normalizeInbound: blocked,
    send: blocked,
    health() {
      return { configured: false, authorizationState: 'BLOCKED', connectionState: 'UNKNOWN', reason: 'NO_SUPPORTED_IMESSAGE_CLOUD_API' };
    },
  };
}

module.exports = { createAppleAdapter };
