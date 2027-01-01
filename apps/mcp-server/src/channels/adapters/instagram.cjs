'use strict';

const { ChannelError } = require('../channel-contract.cjs');

function createInstagramAdapter() {
  const blocked = () => {
    throw new ChannelError('UNSUPPORTED', 'Instagram Messaging requires an eligible Meta account, app approval and an authorized API path; DM delivery is not enabled', 501);
  };
  return {
    id: 'instagram',
    capabilities: ['read_only_pilot', 'stories_publishing_restricted'],
    verifyWebhook: blocked,
    normalizeInbound: blocked,
    send: blocked,
    health() {
      return {
        configured: false,
        authorizationState: 'UNAUTHORIZED_UNVERIFIED',
        connectionState: 'UNKNOWN',
        dmEnabled: false,
        publishingRestriction: 'STORIES_ONLY',
        readOnlyPilot: true,
      };
    },
  };
}

module.exports = { createInstagramAdapter };
