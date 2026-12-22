# Naruto Shippuden Fight Archive

A private, canonical-order fight-scene catalogue for the RADARMatrix Shorts pilot.

## Scope
- Naruto Shippuden only.
- Fight scenes and combat sequences only.
- Shippuden broadcast episode order from episode 1 through episode 500, including anime-only/filler episodes.
- Manga-canon, mixed canon/filler and anime-only material are labelled separately; filler is not silently skipped.
- No general recaps, biographies, lore-only explainers or unrelated scenes.
- No media extraction or publishing is implemented by this archive module.

## Safety and rights
Every fight record begins with footage rights status `unknown` and workflow status `research_pending`. A record cannot enter the production queue unless:
1. its episode range and canon classification are verified;
2. its source references are recorded;
3. a rights decision is `GREEN` for the intended use and monetisation;
4. the channel owner has approved the production job.

The catalogue contains metadata only. It does not contain episode footage, streams, download links or scene timestamps. Never scrape streaming sites, bypass DRM or infer that public availability grants reuse rights.

## Current seeded records
The opening Kazekage Rescue Mission arc is seeded with 33 episode-ordered fight candidates (episodes 1–32), based on an unofficial fight index. These are discovery candidates, not fully verified scene records: canon classification and scene-level timestamps remain pending, and footage rights are unknown. Reconcile each candidate against official episode materials before production. This is the first arc only, not the complete 500-episode archive.

## Use
```js
import { nextEligibleFight, validateFightRecord } from './src/archive.mjs';
import catalogue from './catalogue.json' with { type: 'json' };

const next = nextEligibleFight(catalogue.fights);
// null until a fight is verified and footage rights are GREEN.
```

Run focused tests from repository root:
```bash
node --test tests/naruto-fight-archive.test.mjs
```

Seamless looping is enabled as an editing option only when the scene supports a natural loop; the system must not repeat footage merely to pad duration. This domain module is exposed through the founder-authenticated, read-only Matrix API route `GET /api/shorts/naruto-fights`. The endpoint reads the committed catalogue and reports the next eligible fight; it does not mutate the cursor or trigger media work. It is not yet connected to a durable database, render worker, dUMb, YouTube OAuth or a dedicated RADARMatrix UI panel.
