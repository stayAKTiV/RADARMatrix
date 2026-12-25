const ALLOWED_SERIES = 'Naruto Shippuden';
const ALLOWED_RIGHTS = new Set(['unknown', 'AMBER', 'RED', 'GREEN']);
const ALLOWED_CANON = new Set([
  'manga-canon-adaptation',
  'mixed-canon-filler',
  'anime-only-filler',
  'uncertain'
]);

export function validateFightRecord(fight) {
  const errors = [];
  if (!fight || typeof fight !== 'object') return ['fight record must be an object'];
  if (!fight.id) errors.push('id is required');
  if (!Number.isInteger(fight.canonicalOrderIndex) || fight.canonicalOrderIndex < 1) errors.push('canonicalOrderIndex must be a positive integer');
  if (!Number.isInteger(fight.episodeStart) || fight.episodeStart < 1) errors.push('episodeStart must be a positive integer');
  if (!Number.isInteger(fight.episodeEnd) || fight.episodeEnd < fight.episodeStart) errors.push('episodeEnd must be >= episodeStart');
  if (!Array.isArray(fight.combatants) || fight.combatants.length < 2) errors.push('at least two combatants are required');
  if (!fight.fightLabel || !fight.synopsis) errors.push('fightLabel and synopsis are required');
  if (fight.series && fight.series !== ALLOWED_SERIES) errors.push('only Naruto Shippuden is in scope');
  if (!ALLOWED_CANON.has(fight.canonClassification)) errors.push('canonClassification is invalid');
  if (!fight.rights || !ALLOWED_RIGHTS.has(fight.rights.status)) errors.push('a valid rights status is required');
  if (!Array.isArray(fight.sourceRefs) || fight.sourceRefs.length === 0) errors.push('source references are required');
  if (!Array.isArray(fight.sceneSegments)) errors.push('sceneSegments must be an array');
  if (!Array.isArray(fight.mediaAssets)) errors.push('mediaAssets must be an array');
  return errors;
}

export function validateCatalogue(catalogue) {
  const errors = [];
  if (catalogue?.archiveId !== 'naruto-shippuden-fight-archive') errors.push('unexpected archiveId');
  if (catalogue?.channelProfile?.series !== ALLOWED_SERIES) errors.push('catalogue must be scoped to Naruto Shippuden');
  if (catalogue?.channelProfile?.editorialMode !== 'fight-scenes-only') errors.push('catalogue must be fight-scenes-only');
  if (catalogue?.channelProfile?.publishingEnabled !== false) errors.push('publishing must remain disabled during setup');
  if (!Array.isArray(catalogue?.fights)) errors.push('fights must be an array');
  else {
    const ids = new Set();
    const order = new Set();
    for (const fight of catalogue.fights) {
      for (const error of validateFightRecord(fight)) errors.push(`${fight?.id ?? 'unknown'}: ${error}`);
      if (ids.has(fight.id)) errors.push(`duplicate fight id: ${fight.id}`);
      ids.add(fight.id);
      if (order.has(fight.canonicalOrderIndex)) errors.push(`duplicate canonical order: ${fight.canonicalOrderIndex}`);
      order.add(fight.canonicalOrderIndex);
    }
  }
  return errors;
}

export function isProductionEligible(fight) {
  if (validateFightRecord(fight).length) return false;
  return fight.verificationStatus === 'verified'
    && fight.workflowStatus === 'approved_for_production'
    && fight.rights.status === 'GREEN'
    && fight.rights.monetisationAllowed === true
    && Array.isArray(fight.mediaAssets)
    && fight.mediaAssets.length > 0;
}

export function nextEligibleFight(fights, lastCompletedOrder = 0) {
  if (!Array.isArray(fights)) return null;
  const ordered = [...fights].sort((a, b) => a.canonicalOrderIndex - b.canonicalOrderIndex);
  const next = ordered.find((fight) =>
    fight.canonicalOrderIndex > lastCompletedOrder && isProductionEligible(fight)
  );
  if (!next) return null;
  const earlierUnresolved = ordered.some((fight) =>
    fight.canonicalOrderIndex < next.canonicalOrderIndex
    && fight.canonicalOrderIndex > lastCompletedOrder
    && !isProductionEligible(fight)
  );
  return earlierUnresolved ? null : next;
}

export function isFightOnlyCandidate(candidate) {
  return candidate?.contentType === 'fight-scene'
    && candidate?.series === ALLOWED_SERIES
    && candidate?.combatSequence === true;
}
