'use strict';

/**
 * Founder-owned outbound action policy for the Windsor.ai adapter.
 *
 * This module is a policy boundary, not a Windsor transport. It intentionally
 * defaults to deny and returns approval requirements; callers must verify
 * the server-bound founder principal and obtain a valid one-time approval
 * before executing any write action.
 */

const ALLOWED_ACTIONS = Object.freeze({
  instagram: Object.freeze({
    create_story: 'publish',
    reply_to_message: 'external_message',
    reply_to_comment: 'external_message',
    create_comment: 'external_message',
  }),
  facebook: Object.freeze({
    search_targeting: 'read',
    search_locations: 'read',
    list_audiences: 'read',
    pause_campaign: 'external_change',
    pause_adset: 'external_change',
    pause_ad: 'external_change',
    enable_campaign: 'financial_change',
    enable_adset: 'financial_change',
    enable_ad: 'financial_change',
    set_campaign_budget: 'financial_change',
    set_adset_budget: 'financial_change',
    create_campaign: 'financial_change',
    create_adset: 'financial_change',
    create_ad: 'financial_change',
    update_campaign: 'financial_change',
    update_adset: 'financial_change',
    update_ad: 'external_change',
  }),
  tiktok_organic: Object.freeze({
    create_video_post: 'publish',
    reply_to_comment: 'external_message',
    hide_comment: 'moderation',
    unhide_comment: 'moderation',
  }),
  searchconsole: Object.freeze({
    inspect_url: 'read',
    list_sitemaps: 'read',
  }),
});

const APPROVAL_CLASSES = new Set([
  'publish',
  'external_message',
  'external_change',
  'financial_change',
  'moderation',
]);

function evaluateWindsorAction({ connector, action } = {}) {
  if (typeof connector !== 'string' || typeof action !== 'string') {
    return { allowed: false, requiresApproval: false, reason: 'invalid_action_identity' };
  }

  const connectorId = connector.trim().toLowerCase();
  const actionId = action.trim();
  const policy = ALLOWED_ACTIONS[connectorId];

  if (!policy || !Object.prototype.hasOwnProperty.call(policy, actionId)) {
    return {
      allowed: false,
      requiresApproval: false,
      reason: connectorId === 'instagram' && [
        'create_image_post', 'create_carousel_post', 'create_video_post',
      ].includes(actionId)
        ? 'instagram_stories_only_policy'
        : 'action_not_allowlisted',
    };
  }

  const actionClass = policy[actionId];
  return {
    allowed: true,
    connector: connectorId,
    action: actionId,
    actionClass,
    requiresApproval: APPROVAL_CLASSES.has(actionClass),
    reason: APPROVAL_CLASSES.has(actionClass) ? 'founder_approval_required' : 'read_only_allowed',
  };
}

function listWindsorPolicy() {
  return Object.entries(ALLOWED_ACTIONS).map(([connector, actions]) => ({
    connector,
    actions: Object.entries(actions).map(([action, actionClass]) => ({
      action,
      actionClass,
      requiresApproval: APPROVAL_CLASSES.has(actionClass),
    })),
  }));
}

module.exports = { evaluateWindsorAction, listWindsorPolicy };
