'use strict';

const { ChannelError, required } = require('./channel-contract.cjs');

function createDeliveryService({ registry, conversationService }) {
  if (!registry || !conversationService) throw new ChannelError('DELIVERY_DEPENDENCIES_REQUIRED', 'Channel registry and conversation service are required');
  return {
    async send({ workspaceId, messageId, adapterId = null, text = null, template = null }) {
      const workspace = required(workspaceId, 'workspaceId');
      const id = required(messageId, 'messageId');
      const message = conversationService.getMessage(workspace, id);
      const adapter = registry.get(adapterId || message.channel.provider);
      if (typeof adapter.send !== 'function') throw new ChannelError('UNSUPPORTED', `${adapter.id} does not support outbound delivery`, 501);
      const result = await adapter.send({
        accountId: message.channel.account_id,
        conversationId: message.conversation_id,
        senderId: message.channel.sender_id,
        text: text === null ? message.content.text : required(text, 'text', 16000),
        template,
      });
      const receipt = conversationService.recordDelivery(workspace, id, {
        status: result?.delivered === false ? 'FAILED' : 'SENT',
        provider_message_id: result?.providerMessageId || result?.provider_message_id || null,
        error: result?.error || null,
      });
      return { receipt, delivery: result };
    },
  };
}

module.exports = { createDeliveryService };
