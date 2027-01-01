'use strict';

function createIdentityPairing({ conversationService }) {
  if (!conversationService) throw new Error('conversationService is required');
  return {
    createChallenge: (input) => conversationService.createPairingChallenge(input),
    confirm: (input) => conversationService.confirmPairing(input),
    resolveSender: (input) => conversationService.resolveSender(input.workspaceId, input.principalId, input.channel),
  };
}

module.exports = { createIdentityPairing };
