'use strict';

const { verifyDiscord } = require('../../runtime/webhooks/webhook-verification.cjs');
const { ChannelError, requireConfig, attachmentMetadata } = require('../channel-contract.cjs');

function createDiscordAdapter({ config = {}, fetchImpl = globalThis.fetch } = {}) {
  return {
    id: 'discord',
    capabilities: ['inbound', 'outbound', 'attachments', 'receipts', 'pairing', 'interactions'],
    verifyWebhook({ headers, rawBody }) {
      return verifyDiscord({ headers, rawBody, config });
    },
    normalizeInbound(payload) {
      const interaction = payload?.interaction || payload;
      const message = interaction?.message || payload?.message;
      const user = interaction?.user || interaction?.member?.user || message?.author || {};
      const channelId = interaction?.channel_id || message?.channel_id || '';
      const id = interaction?.id || message?.id || payload?.id;
      if (!id) throw new ChannelError('INVALID_UPDATE', 'Discord interaction or message id is required');
      return {
        providerMessageId: String(id),
        conversationId: String(channelId),
        accountId: String(config.accountId || interaction?.application_id || ''),
        senderId: String(user.id || ''),
        content: { type: 'text', text: String(message?.content || interaction?.data?.name || '') },
        attachments: attachmentMetadata(message?.attachments || []),
      };
    },
    async send({ conversationId, text }) {
      requireConfig(config, ['botToken']);
      if (!conversationId) throw new ChannelError('CONVERSATION_REQUIRED', 'Discord channel id is required');
      if (typeof fetchImpl !== 'function') throw new ChannelError('FETCH_UNAVAILABLE', 'Discord delivery requires fetch', 503);
      const response = await fetchImpl(`https://discord.com/api/v10/channels/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bot ${config.botToken}` },
        body: JSON.stringify({ content: text }),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.id) throw new ChannelError('DELIVERY_FAILED', `Discord delivery failed with status ${response.status}`, 502);
      return { delivered: true, providerMessageId: String(body.id) };
    },
    health() {
      return {
        configured: Boolean(config.publicKey && config.botToken && config.accountId),
        authorizationState: config.publicKey ? 'CONFIGURED_UNVERIFIED' : 'UNAUTHORIZED_UNVERIFIED',
        connectionState: 'UNKNOWN',
        capabilities: ['inbound', 'outbound', 'attachments', 'receipts', 'interactions'],
      };
    },
  };
}

module.exports = { createDiscordAdapter };
