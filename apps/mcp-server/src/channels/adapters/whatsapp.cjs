'use strict';

const { constantTimeEqualHex, hmacSha256 } = require('../../runtime/webhooks/webhook-verification.cjs');
const { ChannelError, requireConfig, attachmentMetadata } = require('../channel-contract.cjs');

function createWhatsAppAdapter({ config = {}, fetchImpl = globalThis.fetch } = {}) {
  return {
    id: 'whatsapp',
    capabilities: ['inbound', 'outbound', 'templates', 'attachments', 'receipts', 'pairing'],
    customerServiceWindowSeconds: 24 * 60 * 60,
    verifyWebhook({ headers, rawBody }) {
      requireConfig(config, ['secret']);
      const signature = headers?.['x-hub-signature-256'];
      if (typeof signature !== 'string') throw new ChannelError('MISSING_HEADER', 'X-Hub-Signature-256 is required');
      const match = /^sha256=([0-9a-f]{64})$/i.exec(signature);
      if (!match || !constantTimeEqualHex(match[1], hmacSha256(config.secret, rawBody))) {
        throw new ChannelError('INVALID_SIGNATURE', 'WhatsApp signature verification failed', 403);
      }
      return { provider: 'whatsapp', verified: true, verificationMethod: 'hmac_sha256_x_hub_signature_256' };
    },
    normalizeInbound(payload) {
      const value = payload?.entry?.[0]?.changes?.[0]?.value;
      const message = value?.messages?.[0];
      if (!message) throw new ChannelError('UNSUPPORTED_EVENT', 'WhatsApp event does not contain an inbound message');
      const contact = value.contacts?.[0] || {};
      return {
        providerMessageId: String(message.id),
        conversationId: String(message.from),
        accountId: String(config.accountId || value.metadata?.phone_number_id || ''),
        senderId: String(message.from || contact.wa_id || ''),
        content: { type: 'text', text: String(message.text?.body || message.caption || '') },
        attachments: attachmentMetadata(message.image ? [message.image] : message.document ? [message.document] : message.audio ? [message.audio] : message.video ? [message.video] : []),
        optInRequired: true,
        customerServiceWindowSeconds: 24 * 60 * 60,
      };
    },
    async send({ accountId, conversationId, text, template }) {
      requireConfig(config, ['accessToken', 'phoneNumberId']);
      if (typeof fetchImpl !== 'function') throw new ChannelError('FETCH_UNAVAILABLE', 'WhatsApp delivery requires fetch', 503);
      const payload = template
        ? { messaging_product: 'whatsapp', to: conversationId, type: 'template', template: { name: template.name, language: { code: template.language || 'en' }, components: template.components || [] } }
        : { messaging_product: 'whatsapp', to: conversationId, type: 'text', text: { body: text } };
      const response = await fetchImpl(`https://graph.facebook.com/v19.0/${config.phoneNumberId || accountId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.accessToken}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.messages?.[0]?.id) throw new ChannelError('DELIVERY_FAILED', `WhatsApp delivery failed with status ${response.status}`, 502);
      return { delivered: true, providerMessageId: String(body.messages[0].id) };
    },
    health() {
      return {
        configured: Boolean(config.secret && config.accessToken && config.phoneNumberId),
        authorizationState: config.accessToken ? 'CONFIGURED_UNVERIFIED' : 'UNAUTHORIZED_UNVERIFIED',
        connectionState: 'UNKNOWN',
        optInRequired: true,
        customerServiceWindowSeconds: 24 * 60 * 60,
      };
    },
  };
}

module.exports = { createWhatsAppAdapter };
