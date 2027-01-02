'use strict';

const { createChannelRegistry } = require('./channel-registry.cjs');
const { createDeliveryService } = require('./delivery-service.cjs');
const { ChannelError, parseJson } = require('./channel-contract.cjs');
const { createTelegramAdapter } = require('./adapters/telegram.cjs');
const { createDiscordAdapter } = require('./adapters/discord.cjs');
const { createWhatsAppAdapter } = require('./adapters/whatsapp.cjs');
const { createInstagramAdapter } = require('./adapters/instagram.cjs');
const { createXAdapter } = require('./adapters/x.cjs');
const { createAppleAdapter } = require('./adapters/apple.cjs');

function defaultRegistry(env = process.env, fetchImpl = globalThis.fetch) {
  return createChannelRegistry([
    createTelegramAdapter({ config: {
      secret: env.TELEGRAM_WEBHOOK_SECRET,
      botToken: env.TELEGRAM_BOT_TOKEN,
      accountId: env.TELEGRAM_ACCOUNT_ID,
    }, fetchImpl }),
    createDiscordAdapter({ config: {
      publicKey: env.DISCORD_PUBLIC_KEY,
      botToken: env.DISCORD_BOT_TOKEN,
      accountId: env.DISCORD_ACCOUNT_ID,
    }, fetchImpl }),
    createWhatsAppAdapter({ config: {
      secret: env.WHATSAPP_WEBHOOK_SECRET,
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      accountId: env.WHATSAPP_ACCOUNT_ID,
    }, fetchImpl }),
    createInstagramAdapter(),
    createXAdapter({ config: {
      accessToken: env.X_ACCESS_TOKEN,
      accountId: env.X_ACCOUNT_ID,
    }, fetchImpl }),
    createAppleAdapter(),
  ]);
}

function createChannelRouter({ registry = null, conversationService, deliveryService = null, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!conversationService) throw new ChannelError('CONVERSATION_SERVICE_REQUIRED', 'Conversation service is required');
  const channels = registry || defaultRegistry(env, fetchImpl);
  const delivery = deliveryService || createDeliveryService({ registry: channels, conversationService });
  return {
    registry: channels,
    delivery,
    receive({ adapterId, headers, rawBody, principal, workspaceId }) {
      const adapter = channels.get(adapterId);
      if (typeof adapter.verifyWebhook !== 'function' || typeof adapter.normalizeInbound !== 'function') {
        throw new ChannelError('UNSUPPORTED', `${adapter.id} does not support inbound webhooks`, 501);
      }
      const verification = adapter.verifyWebhook({ headers, rawBody });
      const payload = parseJson(rawBody);
      const normalized = adapter.normalizeInbound(payload, verification);
      if (normalized.eventType === 'unsupported') return { ignored: true, verification, event: normalized };
      if (!normalized.accountId || !normalized.senderId) {
        throw new ChannelError('SENDER_IDENTITY_REQUIRED', 'Verified channel account and sender identity are required', 403);
      }
      const result = conversationService.ingest({
        ...normalized,
        provider_message_id: normalized.providerMessageId,
        conversation_id: normalized.conversationId,
      }, {
        principal,
        workspaceId,
        channel: {
          provider: adapter.id,
          accountId: normalized.accountId,
          senderId: normalized.senderId,
        },
      });
      return { ...result, verification };
    },
    send: (input) => delivery.send(input),
  };
}

module.exports = {
  createChannelRouter,
  defaultRegistry,
};
