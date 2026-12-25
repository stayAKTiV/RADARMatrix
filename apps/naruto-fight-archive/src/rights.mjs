/**
 * Rights policy engine — the production gate for Naruto Shippuden footage.
 *
 * Copyright is a production gate, not a formality. This module is deliberately
 * FAIL-CLOSED: anything it cannot positively prove is cleared is treated as
 * NOT cleared. There is no "assume it's fine" path, no default-allow, and no
 * way to reach a publishable state without an explicit, evidenced decision.
 *
 * Rights status vocabulary (ordered, least → most permissive):
 *   unknown  — no decision recorded. Never publishable.
 *   RED      — known to be prohibited for the intended use. Never publishable.
 *   AMBER    — a decision exists but is conditional/incomplete (e.g. licence
 *              pending, territory-limited, platform-limited). Never publishable
 *              until it is upgraded to GREEN with evidence.
 *   GREEN    — cleared for the intended use, with evidence references.
 *
 * A GREEN decision is only honoured when it carries:
 *   - at least one evidence reference (a licence, permission, or written grant)
 *   - an explicit permitted-platforms list that includes the target platform
 *   - an explicit monetisation decision
 *   - a non-expired validity window (if one is recorded)
 *
 * Nothing here downloads, scrapes, or inspects footage. It only decides whether
 * a human-recorded rights decision permits a given publication.
 */

export const RIGHTS_STATUSES = Object.freeze(['unknown', 'RED', 'AMBER', 'GREEN']);

/** The only platform this pilot publishes to. */
export const TARGET_PLATFORM = 'youtube';

/**
 * Source-material classes. Only `licensed` and `owner-produced` can ever be
 * cleared. Everything else is structurally unpublishable regardless of what a
 * rights record claims, because the acquisition itself would be unlawful.
 */
export const SOURCE_CLASSES = Object.freeze({
  LICENSED: 'licensed',
  OWNER_PRODUCED: 'owner-produced',
  PUBLICLY_ACCESSIBLE: 'publicly-accessible',
  STREAMING_CAPTURE: 'streaming-capture',
  DRM_BYPASS: 'drm-bypass',
  UNKNOWN: 'unknown',
});

const LAWFUL_SOURCE_CLASSES = new Set([SOURCE_CLASSES.LICENSED, SOURCE_CLASSES.OWNER_PRODUCED]);

/**
 * Reasons a rights record is not publishable. Empty array === cleared.
 * Every reason is a hard block; there is no severity ranking that lets one
 * through.
 */
export function rightsBlockers(rights, { platform = TARGET_PLATFORM, now = new Date() } = {}) {
  const blockers = [];
  if (!rights || typeof rights !== 'object') return ['rights record is missing'];

  if (!RIGHTS_STATUSES.includes(rights.status)) {
    blockers.push(`rights status "${rights.status}" is not a recognised status`);
    return blockers;
  }

  if (rights.status === 'unknown') blockers.push('rights status is unknown — no decision has been recorded');
  if (rights.status === 'RED') blockers.push('rights status is RED — use is prohibited');
  if (rights.status === 'AMBER') blockers.push('rights status is AMBER — decision is conditional or incomplete');

  // Source class is checked independently of status: a GREEN record over
  // unlawfully obtained footage is still a block.
  const sourceClass = rights.sourceClass ?? SOURCE_CLASSES.UNKNOWN;
  if (!LAWFUL_SOURCE_CLASSES.has(sourceClass)) {
    blockers.push(
      `source class "${sourceClass}" is not a lawful acquisition basis ` +
        `(only ${[...LAWFUL_SOURCE_CLASSES].join(' / ')} can be cleared)`
    );
  }

  if (rights.status === 'GREEN') {
    if (!Array.isArray(rights.evidenceRefs) || rights.evidenceRefs.length === 0) {
      blockers.push('GREEN requires at least one evidence reference');
    } else {
      const unusable = rights.evidenceRefs.filter(
        (ref) => !ref || typeof ref !== 'object' || !ref.reference || !ref.kind
      );
      if (unusable.length) blockers.push('every evidence reference needs a kind and a reference');
    }

    if (!Array.isArray(rights.permittedPlatforms) || !rights.permittedPlatforms.includes(platform)) {
      blockers.push(`GREEN does not permit platform "${platform}"`);
    }

    if (typeof rights.monetisationAllowed !== 'boolean') {
      blockers.push('GREEN requires an explicit monetisation decision');
    }

    if (rights.validUntil) {
      const expiry = new Date(rights.validUntil);
      if (Number.isNaN(expiry.getTime())) {
        blockers.push('validUntil is not a valid date');
      } else if (expiry.getTime() <= now.getTime()) {
        blockers.push(`rights clearance expired on ${rights.validUntil}`);
      }
    }
  }

  return blockers;
}

/** True only when the rights record is fully cleared for the target platform. */
export function isRightsCleared(rights, options) {
  return rightsBlockers(rights, options).length === 0;
}

/**
 * A fight may enter the render queue only when its rights are cleared AND the
 * episode/fight reference has been verified by a human. Verification and rights
 * are independent gates — clearing one never implies the other.
 */
export function isRenderable(fight, options) {
  if (!fight || typeof fight !== 'object') return false;
  if (fight.verificationStatus !== 'verified') return false;
  if (!Array.isArray(fight.sceneSegments) || fight.sceneSegments.length === 0) return false;
  if (!Array.isArray(fight.mediaAssets) || fight.mediaAssets.length === 0) return false;
  return isRightsCleared(fight.rights, options);
}

/**
 * A rendered clip may be published only when it is renderable, has passed
 * quality control, and a human has approved that specific clip.
 */
export function isPublishable(fight, clip, options) {
  if (!isRenderable(fight, options)) return false;
  if (!clip || typeof clip !== 'object') return false;
  if (clip.qualityControl?.passed !== true) return false;
  if (clip.approval?.approved !== true) return false;
  if (!clip.approval?.approvedBy) return false;
  if (!clip.outputPath) return false;
  return true;
}

/**
 * Human-readable explanation of why something is blocked, for the dashboard and
 * for job records. Never returns an empty string for a blocked item.
 */
export function explainBlock(fight, clip, options) {
  const reasons = [];
  if (!fight) return 'fight record is missing';
  if (fight.verificationStatus !== 'verified') {
    reasons.push(`episode/fight reference is "${fight.verificationStatus ?? 'unset'}", not verified`);
  }
  if (!Array.isArray(fight.sceneSegments) || fight.sceneSegments.length === 0) {
    reasons.push('no scene boundaries have been recorded');
  }
  if (!Array.isArray(fight.mediaAssets) || fight.mediaAssets.length === 0) {
    reasons.push('no cleared source media is attached');
  }
  reasons.push(...rightsBlockers(fight.rights, options));
  if (clip) {
    if (clip.qualityControl?.passed !== true) reasons.push('quality control has not passed');
    if (clip.approval?.approved !== true) reasons.push('clip has not been approved for publication');
  }
  return reasons.join('; ');
}
