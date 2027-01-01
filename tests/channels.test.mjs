import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const { createConversationService } = require('../apps/mcp-server/src/channels/conversation-service.cjs');
const { createChannelRegistry } = require('../apps/mcp-server/src/channels/channel-registry.cjs');
const { createChannelRouter } = require('../apps/mcp-server/src/channels/channel-router.cjs');
const { createTelegramAdapter } = require('../apps/mcp-server/src/channels/adapters/telegram.cjs');
const { createWhatsAppAdapter } = require('../apps/mcp-server/src/channels/adapters/whatsapp.cjs');
const { createInstagramAdapter } = require('../apps/mcp-server/src/channels/adapters/instagram.cjs');
const { createAppleAdapter } = require('../apps/mcp-server/src/channels/adapters/apple.cjs');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
const principal = { principalId: 'founder' };
const channel = { provider: 'telegram', accountId: 'bot', senderId: '42' };

function pairedService() {
  const service = createConversationService({ runtimeMode: 'test', now: () => new Date('2027-01-01T00:00:00Z') });
  const challenge = service.createPairingChallenge({ workspaceId: 'w_one', principalId: 'founder', channel });
  service.confirmPairing({ challengeId: challenge.challenge_id, token: challenge.token, confirmedBy: 'founder' });
  return service;
}

test('unpaired senders cannot create conversations', () => {
  const service = createConversationService({ runtimeMode: 'test' });
  assert.throws(() => service.ingest({ text: 'hello' }, { principal, workspaceId: 'w_one', channel }), (error) => error.code === 'SENDER_NOT_PAIRED');
});

test('pairing requires the correct token and founder confirmation', () => {
  const service = createConversationService({ runtimeMode: 'test' });
  const challenge = service.createPairingChallenge({ workspaceId: 'w_one', principalId: 'founder', channel });
  assert.throws(() => service.confirmPairing({ challengeId: challenge.challenge_id, token: 'wrong', confirmedBy: 'founder' }), (error) => error.code === 'PAIRING_CHALLENGE_INVALID');
  assert.throws(() => service.confirmPairing({ challengeId: challenge.challenge_id, token: challenge.token, confirmedBy: 'attacker' }), (error) => error.code === 'PAIRING_NOT_FOUNDER');
  const pairing = service.confirmPairing({ challengeId: challenge.challenge_id, token: challenge.token, confirmedBy: 'founder' });
  assert.equal(pairing.principal_id, 'founder');
});

test('ingestion deduplicates, preserves continuity and isolates workspaces', () => {
  const service = pairedService();
  const input = { text: 'hello', provider_message_id: 'update-1', idempotency_key: 'key-1' };
  const first = service.ingest(input, { principal, workspaceId: 'w_one', channel });
  const duplicate = service.ingest(input, { principal, workspaceId: 'w_one', channel });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.envelope.message_id, first.envelope.message_id);
  const next = service.ingest({ text: 'next', provider_message_id: 'update-2', idempotency_key: 'key-2' }, { principal, workspaceId: 'w_one', channel });
  assert.equal(next.envelope.conversation_id, first.envelope.conversation_id);
  assert.equal(next.envelope.sequence, 2);
  assert.equal(service.getConversation('w_one', first.envelope.conversation_id).messages.length, 2);
  assert.throws(() => service.getConversation('w_two', first.envelope.conversation_id), (error) => error.code === 'CONVERSATION_NOT_FOUND');
  const receipt = service.recordDelivery('w_one', first.envelope.message_id, { status: 'SENT', provider_message_id: 'reply-1' });
  assert.equal(receipt.message_id, first.envelope.message_id);
});

test('Telegram router verifies the secret and ingests through the canonical service', () => {
  const service = pairedService();
  const registry = createChannelRegistry([createTelegramAdapter({ config: { secret: 'telegram-secret', accountId: 'bot', botToken: 'token' } })]);
  const router = createChannelRouter({ registry, conversationService: service });
  const payload = { update_id: 7, message: { message_id: 9, from: { id: 42 }, chat: { id: 42 }, text: 'hello telegram' } };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const result = router.receive({
    adapterId: 'telegram',
    headers: { 'x-telegram-bot-api-secret-token': 'telegram-secret' },
    rawBody,
    principal,
    workspaceId: 'w_one',
  });
  assert.equal(result.duplicate, false);
  assert.equal(result.envelope.content.text, 'hello telegram');
  assert.equal(result.verification.verified, true);
});

test('WhatsApp verifies the official HMAC header and rejects forged events', () => {
  const adapter = createWhatsAppAdapter({ config: { secret: 'whatsapp-secret' } });
  const rawBody = Buffer.from('{"entry":[]}');
  const signature = createHmac('sha256', 'whatsapp-secret').update(rawBody).digest('hex');
  const verified = adapter.verifyWebhook({ headers: { 'x-hub-signature-256': `sha256=${signature}` }, rawBody });
  assert.equal(verified.verified, true);
  assert.throws(() => adapter.verifyWebhook({ headers: { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` }, rawBody }), (error) => error.code === 'INVALID_SIGNATURE');
});

test('Instagram and Apple report honest blocked states', () => {
  const instagram = createInstagramAdapter();
  const apple = createAppleAdapter();
  assert.equal(instagram.health().dmEnabled, false);
  assert.equal(instagram.health().publishingRestriction, 'STORIES_ONLY');
  assert.throws(() => instagram.send({}), (error) => error.code === 'UNSUPPORTED');
  assert.throws(() => apple.send({}), (error) => error.code === 'BLOCKED');
});

export async function runAllTests() {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✗ ${name}: ${error.stack || error.message}`);
    }
  }
  console.log(`Channel tests: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runAllTests();
  if (result.failed) process.exit(1);
}
