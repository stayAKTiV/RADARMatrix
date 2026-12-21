import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { evaluateWindsorAction, listWindsorPolicy } = require('../apps/mcp-server/src/runtime/windsor-action-policy.cjs');

export async function runAllTests() {
  let passed = 0;
  const check = (name, fn) => {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  };

  check('Instagram Stories publishing is allowed only with founder approval', () => {
    assert.deepEqual(evaluateWindsorAction({ connector: 'instagram', action: 'create_story' }), {
      allowed: true,
      connector: 'instagram',
      action: 'create_story',
      actionClass: 'publish',
      requiresApproval: true,
      reason: 'founder_approval_required',
    });
  });

  for (const action of ['create_image_post', 'create_carousel_post', 'create_video_post']) {
    check('Instagram ' + action + ' is denied by Stories-only policy', () => {
      const result = evaluateWindsorAction({ connector: 'instagram', action });
      assert.equal(result.allowed, false);
      assert.equal(result.reason, 'instagram_stories_only_policy');
      assert.equal(result.requiresApproval, false);
    });
  }

  check('Instagram DM replies are approval-gated', () => {
    const result = evaluateWindsorAction({ connector: 'instagram', action: 'reply_to_message' });
    assert.equal(result.allowed, true);
    assert.equal(result.requiresApproval, true);
  });

  check('Facebook budget changes are approval-gated', () => {
    const result = evaluateWindsorAction({ connector: 'facebook', action: 'set_campaign_budget' });
    assert.equal(result.allowed, true);
    assert.equal(result.actionClass, 'financial_change');
    assert.equal(result.requiresApproval, true);
  });

  check('Destructive Facebook campaign deletion is denied', () => {
    assert.equal(evaluateWindsorAction({ connector: 'facebook', action: 'delete_campaign' }).allowed, false);
  });

  check('TikTok publishing is approval-gated', () => {
    const result = evaluateWindsorAction({ connector: 'tiktok_organic', action: 'create_video_post' });
    assert.equal(result.allowed, true);
    assert.equal(result.requiresApproval, true);
  });

  check('Search Console reads do not require approval', () => {
    const result = evaluateWindsorAction({ connector: 'searchconsole', action: 'list_sitemaps' });
    assert.equal(result.allowed, true);
    assert.equal(result.requiresApproval, false);
  });

  check('unknown connectors and actions fail closed', () => {
    assert.equal(evaluateWindsorAction({ connector: 'unknown', action: 'anything' }).allowed, false);
    assert.equal(evaluateWindsorAction({ connector: 'instagram', action: 'boost_post' }).allowed, false);
    assert.equal(evaluateWindsorAction({ connector: 'instagram' }).allowed, false);
  });

  check('published policy is explicit and excludes Instagram feed/Reels actions', () => {
    const instagram = listWindsorPolicy().find((x) => x.connector === 'instagram');
    assert.ok(instagram);
    assert.deepEqual(instagram.actions.map((x) => x.action).filter((x) => x.startsWith('create_')), ['create_story', 'create_comment']);
  });

  return { passed, failed: 0 };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  await runAllTests();
}
