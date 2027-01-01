'use strict';

const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

const SCHEMA_VERSION = '1.0';

class ConversationError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ConversationError';
    this.code = code;
    this.status = status;
  }
}

function required(value, field, maxLength = 300) {
  if (typeof value !== 'string' || !value.trim()) throw new ConversationError('INVALID_INPUT', `${field} is required`);
  const result = value.trim();
  if (result.length > maxLength) throw new ConversationError('INVALID_INPUT', `${field} is too long`);
  return result;
}

function optional(value, field, maxLength = 300) {
  if (value === undefined || value === null || value === '') return null;
  return required(value, field, maxLength);
}

function emptyState() {
  return { schemaVersion: 1, conversations: [], messages: [], pairings: [], challenges: [], receipts: [] };
}

function createMemoryStore() {
  let state = emptyState();
  return {
    load: () => JSON.parse(JSON.stringify(state)),
    save: (next) => { state = JSON.parse(JSON.stringify(next)); },
  };
}

function createFileStore(filePath) {
  const path = resolve(filePath);
  return {
    load() {
      if (!existsSync(path)) return emptyState();
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      if (!parsed || !Array.isArray(parsed.conversations) || !Array.isArray(parsed.messages)) {
        throw new ConversationError('CORRUPT_STORE', 'Conversation store is malformed', 500);
      }
      return { ...emptyState(), ...parsed };
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      renameSync(temporary, path);
    },
  };
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function createConversationService({
  store = null,
  filePath = null,
  queue = null,
  runtimeMode = process.env.RADARMATRIX_RUNTIME_MODE || 'fail_closed',
  now = () => new Date(),
  id = () => randomUUID(),
} = {}) {
  let backend = store;
  if (!backend && filePath) backend = createFileStore(filePath);
  if (!backend && (runtimeMode === 'development' || runtimeMode === 'test')) backend = createMemoryStore();
  if (!backend) throw new ConversationError('DURABLE_STORE_REQUIRED', 'A durable conversation store is required', 503);

  function mutate(callback) {
    const state = backend.load();
    const result = callback(state);
    backend.save(state);
    return result;
  }

  function pairingFor(state, workspace, channel, principalId) {
    return state.pairings.find((pairing) => pairing.workspace_id === workspace
      && pairing.channel.provider === channel.provider
      && pairing.channel.account_id === channel.account_id
      && pairing.channel.sender_id === channel.sender_id
      && pairing.principal_id === principalId);
  }

  function normalizeMessage(input, { principal, workspaceId, channel }) {
    const workspace = required(workspaceId, 'workspaceId');
    const principalId = required(principal?.principalId || principal?.principal_id || principal?.caller_id, 'principalId');
    const provider = required(channel?.provider, 'channel.provider');
    const accountId = required(channel?.accountId || channel?.account_id, 'channel.accountId');
    const senderId = required(channel?.senderId || channel?.sender_id, 'channel.senderId');
    const text = required(input?.content?.text || input?.text || input?.message, 'content.text', 16000);
    const attachments = Array.isArray(input?.attachments) ? input.attachments.slice(0, 20).map((attachment) => ({
      id: optional(attachment?.id, 'attachment.id', 200),
      type: optional(attachment?.type, 'attachment.type', 100),
      name: optional(attachment?.name, 'attachment.name', 300),
      mimeType: optional(attachment?.mimeType || attachment?.mime_type, 'attachment.mimeType', 200),
      size: Number.isInteger(attachment?.size) && attachment.size >= 0 ? attachment.size : null,
    })) : [];
    return {
      schema_version: SCHEMA_VERSION,
      message_id: `msg_${id()}`,
      conversation_id: optional(input?.conversation_id, 'conversation_id'),
      task_id: `task_${id()}`,
      workspace_id: workspace,
      principal_id: principalId,
      channel: { provider, account_id: accountId, sender_id: senderId },
      content: { type: 'text', text },
      attachments,
      received_at: now().toISOString(),
      permissions: [],
      approval_context: null,
      provenance: {
        provider_message_id: optional(input?.provider_message_id || input?.external_id, 'provider_message_id'),
        idempotency_key: optional(input?.idempotency_key || input?.idempotencyKey, 'idempotency_key'),
        source: 'channel-adapter',
      },
      sequence: null,
    };
  }

  function createPairingChallenge({ workspaceId, principalId, channel, ttlMs = 15 * 60 * 1000 }) {
    const workspace = required(workspaceId, 'workspaceId');
    const principal = required(principalId, 'principalId');
    const provider = required(channel?.provider, 'channel.provider');
    const accountId = required(channel?.accountId || channel?.account_id, 'channel.accountId');
    const senderId = required(channel?.senderId || channel?.sender_id, 'channel.senderId');
    const token = randomUUID();
    const challenge = {
      challenge_id: `pair_${id()}`,
      workspace_id: workspace,
      principal_id: principal,
      channel: { provider, account_id: accountId, sender_id: senderId },
      token_hash: hashToken(token),
      expires_at: new Date(now().getTime() + ttlMs).toISOString(),
      confirmed_at: null,
    };
    mutate((state) => { state.challenges.push(challenge); });
    return { challenge_id: challenge.challenge_id, token, expires_at: challenge.expires_at };
  }

  function confirmPairing({ challengeId, token, confirmedBy }) {
    const id = required(challengeId, 'challengeId');
    const principal = required(confirmedBy, 'confirmedBy');
    return mutate((state) => {
      const challenge = state.challenges.find((candidate) => candidate.challenge_id === id);
      if (!challenge || challenge.confirmed_at || new Date(challenge.expires_at) <= now()) {
        throw new ConversationError('PAIRING_CHALLENGE_INVALID', 'Pairing challenge is invalid or expired', 403);
      }
      if (!safeEqual(challenge.token_hash, hashToken(required(token, 'token')))) {
        throw new ConversationError('PAIRING_CHALLENGE_INVALID', 'Pairing challenge token does not match', 403);
      }
      if (challenge.principal_id !== principal) {
        throw new ConversationError('PAIRING_NOT_FOUNDER', 'Only the authorized founder principal can confirm pairing', 403);
      }
      const pairing = {
        workspace_id: challenge.workspace_id,
        principal_id: challenge.principal_id,
        channel: challenge.channel,
        confirmed_by: principal,
        confirmed_at: now().toISOString(),
      };
      state.pairings = state.pairings.filter((candidate) => !(candidate.workspace_id === pairing.workspace_id
        && candidate.channel.provider === pairing.channel.provider
        && candidate.channel.account_id === pairing.channel.account_id
        && candidate.channel.sender_id === pairing.channel.sender_id));
      state.pairings.push(pairing);
      challenge.confirmed_at = pairing.confirmed_at;
      return pairing;
    });
  }

  function ingest(input, options) {
    const envelope = normalizeMessage(input, options);
    const channel = envelope.channel;
    return mutate((state) => {
      if (!pairingFor(state, envelope.workspace_id, channel, envelope.principal_id)) {
        throw new ConversationError('SENDER_NOT_PAIRED', 'Channel sender is not paired to the authenticated principal', 403);
      }
      const providerKey = envelope.provenance.provider_message_id;
      const idempotencyKey = envelope.provenance.idempotency_key;
      const duplicate = state.messages.find((message) => message.workspace_id === envelope.workspace_id
        && message.channel.provider === channel.provider
        && message.channel.account_id === channel.account_id
        && ((providerKey && message.provenance.provider_message_id === providerKey)
          || (idempotencyKey && message.provenance.idempotency_key === idempotencyKey)));
      if (duplicate) return { envelope: duplicate, conversation: state.conversations.find((item) => item.id === duplicate.conversation_id), duplicate: true, task_id: duplicate.task_id || null };

      let conversation = envelope.conversation_id
        ? state.conversations.find((item) => item.id === envelope.conversation_id)
        : null;
      if (envelope.conversation_id && conversation && (conversation.workspace_id !== envelope.workspace_id
        || conversation.principal_id !== envelope.principal_id
        || conversation.channel.account_id !== channel.account_id)) {
        throw new ConversationError('CONVERSATION_FORBIDDEN', 'Conversation does not belong to this principal and channel', 403);
      }
      if (!conversation) {
        conversation = state.conversations.find((item) => item.workspace_id === envelope.workspace_id
          && item.principal_id === envelope.principal_id
          && item.channel.provider === channel.provider
          && item.channel.account_id === channel.account_id
          && item.channel.sender_id === channel.sender_id
          && item.status === 'open');
      }
      if (!conversation) {
        conversation = {
          id: envelope.conversation_id || `conv_${id()}`,
          workspace_id: envelope.workspace_id,
          principal_id: envelope.principal_id,
          channel,
          status: 'open',
          created_at: envelope.received_at,
          updated_at: envelope.received_at,
        };
        state.conversations.push(conversation);
      }
      envelope.conversation_id = conversation.id;
      envelope.sequence = state.messages.filter((message) => message.conversation_id === conversation.id).length + 1;
      let taskId = envelope.task_id;
      if (queue) {
        const task = queue.enqueue({
          kind: 'agent.plan',
          agentId: 'radar_orchestrator',
          input: { request: envelope.content.text, messageId: envelope.message_id },
          workspaceId: envelope.workspace_id,
          actorId: envelope.principal_id,
          contextRefs: [conversation.id],
          permissions: [],
          idempotencyKey: idempotencyKey || envelope.message_id,
          correlationId: conversation.id,
        });
        taskId = task.id;
        envelope.task_id = taskId;
      }
      const stored = { ...envelope, task_id: taskId };
      state.messages.push(stored);
      conversation.updated_at = envelope.received_at;
      return { envelope: stored, conversation, duplicate: false, task_id: taskId };
    });
  }

  function listConversations(workspaceId) {
    const workspace = required(workspaceId, 'workspaceId');
    return backend.load().conversations.filter((conversation) => conversation.workspace_id === workspace);
  }

  function getConversation(workspaceId, conversationId) {
    const workspace = required(workspaceId, 'workspaceId');
    const id = required(conversationId, 'conversationId');
    const state = backend.load();
    const conversation = state.conversations.find((item) => item.id === id && item.workspace_id === workspace);
    if (!conversation) throw new ConversationError('CONVERSATION_NOT_FOUND', 'Conversation not found', 404);
    return {
      ...conversation,
      messages: state.messages.filter((message) => message.conversation_id === id && message.workspace_id === workspace),
    };
  }

  function resolveSender(workspaceId, principalId, channel) {
    const workspace = required(workspaceId, 'workspaceId');
    const principal = required(principalId, 'principalId');
    const provider = required(channel?.provider, 'channel.provider');
    const accountId = required(channel?.accountId || channel?.account_id, 'channel.accountId');
    const senderId = required(channel?.senderId || channel?.sender_id, 'channel.senderId');
    return pairingFor(backend.load(), workspace, { provider, account_id: accountId, sender_id: senderId }, principal) || null;
  }

  function getMessage(workspaceId, messageId) {
    const workspace = required(workspaceId, 'workspaceId');
    const id = required(messageId, 'messageId');
    const message = backend.load().messages.find((item) => item.message_id === id && item.workspace_id === workspace);
    if (!message) throw new ConversationError('MESSAGE_NOT_FOUND', 'Message not found', 404);
    return message;
  }

  function recordDelivery(workspaceId, messageId, receipt) {
    const workspace = required(workspaceId, 'workspaceId');
    const messageKey = required(messageId, 'messageId');
    return mutate((state) => {
      const message = state.messages.find((item) => item.message_id === messageKey && item.workspace_id === workspace);
      if (!message) throw new ConversationError('MESSAGE_NOT_FOUND', 'Message not found', 404);
      const record = {
        id: `receipt_${id()}`,
        workspace_id: workspace,
        message_id: messageKey,
        channel: message.channel,
        status: required(receipt?.status || 'SENT', 'receipt.status', 100),
        provider_message_id: optional(receipt?.provider_message_id, 'receipt.provider_message_id'),
        recorded_at: now().toISOString(),
        error: optional(receipt?.error, 'receipt.error', 500),
      };
      state.receipts.push(record);
      return record;
    });
  }

  return {
    normalizeMessage,
    ingest,
    createPairingChallenge,
    confirmPairing,
    listConversations,
    getConversation,
    getMessage,
    resolveSender,
    recordDelivery,
  };
}

module.exports = {
  SCHEMA_VERSION,
  ConversationError,
  createConversationService,
  createFileStore,
  createMemoryStore,
};
