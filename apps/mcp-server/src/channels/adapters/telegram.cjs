'use strict';

const { verifyTelegram } = require('../../runtime/webhooks/webhook-verification.cjs');
const { ChannelError, required, requireConfig, attachmentMetadata } = require('../channel-contract.cjs');

function createTelegramAdapter({ config = {}, fetchImpl = globalThis.fetch } = {}) {
  return {
    id: 'telegram',
    capabilities: ['inbound', 'outbound', 'attachments', 'receipts', 'pairing'],
    verifyWebhook({ headers, rawBody }) {
      return verifyTelegram({ headers, rawBody, config });
    },
    normalizeInbound(payload) {
      if (!payload || !Number.isInteger(payload.update_id)) throw new ChannelError('INVALID_UPDATE', 'Telegram update_id is required');
      const message = payload.message || payload.edited_message || payload.channel_post;
      if (!message) return { providerMessageId: String(payload.update_id), eventType: 'unsupported', content: { type: 'unsupported', text: '' }, attachments: [] };
      const sender = message.from || {};
      const chat = message.chat || {};
      return {
        providerMessageId: String(payload.update_id),
        conversationId: String(chat.id || sender.id || ''),
        accountId: String(config.accountId || chat.id || ''),
        senderId: String(sender.id || chat.id || ''),
        content: { type: 'text', text: String(message.text || message.caption || '') },
        attachments: attachmentMetadata(message.photo || (message.document ? [message.document] : [])),
      };
    },
    async send({ accountId, conversationId, text }) {
      requireConfig(config, ['botToken']);
      if (typeof fetchImpl !== 'function') throw new ChannelError('FETCH_UNAVAILABLE', 'Telegram delivery requires fetch', 503);
      const response = await fetchImpl(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: conversationId || accountId, text }),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new ChannelError('DELIVERY_FAILED', `Telegram delivery failed with status ${response.status}`, 502);
      return { delivered: true, providerMessageId: String(body.result?.message_id || '') };
    },
    health() {
      return {
        configured: Boolean(config.botToken && config.accountId && config.secret),
        authorizationState: config.botToken ? 'CONFIGURED_UNVERIFIED' : 'UNAUTHORIZED_UNVERIFIED',
        connectionState: 'UNKNOWN',
        capabilities: ['inbound', 'outbound', 'attachments', 'receipts'],
      };
    },
  };
}

module.exports = { createTelegramAdapter };
