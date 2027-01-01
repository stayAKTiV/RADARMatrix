'use strict';

const { ChannelError, requireConfig } = require('../channel-contract.cjs');

function createXAdapter({ config = {}, fetchImpl = globalThis.fetch } = {}) {
  const unsupported = () => {
    throw new ChannelError('UNSUPPORTED', 'X webhook verification is not implemented for this account; use an officially supported signed event source', 501);
  };
  return {
    id: 'x',
    capabilities: ['oauth', 'direct_messages', 'rate_limit_visibility'],
    verifyWebhook: unsupported,
    normalizeInbound(payload) {
      const message = payload?.data;
      if (!message?.id || !message?.text) throw new ChannelError('UNSUPPORTED_EVENT', 'X event does not contain a supported direct message');
      return {
        providerMessageId: String(message.id),
        conversationId: String(message.conversation_id || message.id),
        accountId: String(config.accountId || ''),
        senderId: String(message.sender_id || ''),
        content: { type: 'text', text: String(message.text) },
        attachments: [],
      };
    },
    async send({ conversationId, text }) {
      requireConfig(config, ['accessToken']);
      if (!conversationId) throw new ChannelError('CONVERSATION_REQUIRED', 'X conversation id is required');
      if (typeof fetchImpl !== 'function') throw new ChannelError('FETCH_UNAVAILABLE', 'X delivery requires fetch', 503);
      const response = await fetchImpl(`https://api.x.com/2/dm/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.accessToken}` },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.data?.id) {
        const rateLimit = response.headers?.get?.('x-rate-limit-remaining') || null;
        throw new ChannelError('DELIVERY_FAILED', `X delivery failed with status ${response.status}${rateLimit === null ? '' : `; rate limit remaining ${rateLimit}`}`, 502);
      }
      return { delivered: true, providerMessageId: String(body.data.id), rateLimitRemaining: response.headers?.get?.('x-rate-limit-remaining') || null };
    },
    health() {
      return {
        configured: Boolean(config.accessToken && config.accountId),
        authorizationState: config.accessToken ? 'CONFIGURED_UNVERIFIED' : 'UNAUTHORIZED_UNVERIFIED',
        connectionState: 'UNKNOWN',
        scrapingAllowed: false,
      };
    },
  };
}

module.exports = { createXAdapter };
