import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  validateCatalogue,
  validateFightRecord,
  isProductionEligible,
  nextEligibleFight,
  isFightOnlyCandidate
} from '../apps/naruto-fight-archive/src/archive.mjs';

const catalogue = JSON.parse(await readFile(
  new URL('../apps/naruto-fight-archive/catalogue.json', import.meta.url),
  'utf8'
));

test('Naruto Shippuden fight archive seed validates', () => {
  assert.deepEqual(validateCatalogue(catalogue), []);
});

test('opening Kazekage Rescue arc has 33 ordered fight candidates starting at episode 1', () => {\n  assert.equal(catalogue.fights.length, 33);\n  assert.equal(catalogue.fights[0].episodeStart, 1);\n  assert.equal(catalogue.fights[0].fightLabel, 'Sasuke vs Naruto');\n  assert.equal(catalogue.fights.at(-1).episodeStart, 32);\n  assert.deepEqual(catalogue.fights.map((fight) => fight.canonicalOrderIndex), Array.from({ length: 33 }, (_, i) => i + 1));\n});\n\ntest('looping is configured as seamless only when appropriate', () => {\n  assert.equal(catalogue.channelProfile.looping.enabled, true);\n  assert.equal(catalogue.channelProfile.looping.publicPublishingEnabled, false);\n  assert.equal(catalogue.channelProfile.looping.neverRepeatFootageToFakeDuration, true);\n});\n\ntest('archive is scoped to fight scenes and Shippuden only', () => {
  assert.equal(catalogue.channelProfile.editorialMode, 'fight-scenes-only');
  assert.equal(isFightOnlyCandidate({
    contentType: 'fight-scene',
    series: 'Naruto Shippuden',
    combatSequence: true
  }), true);
  assert.equal(isFightOnlyCandidate({
    contentType: 'character-biography',
    series: 'Naruto Shippuden',
    combatSequence: false
  }), false);
  assert.equal(isFightOnlyCandidate({
    contentType: 'fight-scene',
    series: 'Naruto',
    combatSequence: true
  }), false);
});

test('unknown rights keep every seeded fight out of production', () => {
  for (const fight of catalogue.fights) {
    assert.equal(fight.rights.status, 'unknown');
    assert.equal(isProductionEligible(fight), false);
  }
  assert.equal(nextEligibleFight(catalogue.fights), null);
});

test('canonical queue refuses to skip an earlier unresolved fight', () => {
  const eligible = (id, order) => ({
    id,
    canonicalOrderIndex: order,
    episodeStart: order,
    episodeEnd: order,
    combatants: ['A', 'B'],
    fightLabel: id,
    synopsis: 'A verified fight.',
    canonClassification: 'manga-canon-adaptation',
    verificationStatus: 'verified',
    workflowStatus: 'approved_for_production',
    rights: { status: 'GREEN', monetisationAllowed: true },
    sourceRefs: [{ url: 'https://example.com/source' }],
    sceneSegments: [],
    mediaAssets: [{ assetId: 'licensed-asset' }]
  });
  const firstBlocked = eligible('first', 1);
  firstBlocked.rights.status = 'AMBER';
  const secondReady = eligible('second', 2);
  assert.equal(nextEligibleFight([secondReady, firstBlocked]), null);
  assert.equal(nextEligibleFight([secondReady], 1).id, 'second');
});

test('invalid episode ranges and missing sources fail validation', () => {
  const invalid = {
    ...catalogue.fights[0],
    episodeStart: 9,
    episodeEnd: 2,
    sourceRefs: []
  };
  assert.ok(validateFightRecord(invalid).length >= 2);
});
