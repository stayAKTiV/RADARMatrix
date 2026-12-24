# Naruto Shippuden Fight Archive

A private, canonical-order fight-scene catalogue and publishing pipeline for the RADARMatrix Shorts pilot.

## Scope

- Naruto Shippuden only.
- Fight scenes and combat sequences only.
- Shippuden broadcast episode order from episode 1 through episode 500, including anime-only/filler episodes.
- Manga-canon, mixed canon/filler and anime-only material are labelled separately; filler is not silently skipped.
- No general recaps, biographies, lore-only explainers or unrelated scenes.

## What is implemented

| Component | File | Status |
|---|---|---|
| Catalogue + validation | `catalogue.json`, `src/archive.mjs` | Implemented, 33 seeded candidates |
| Rights policy (fail-closed) | `src/rights.mjs` | Implemented, tested |
| Chronological queue | `src/queue.mjs` | Implemented, tested |
| Durable operations ledger | `src/store.mjs` | Implemented, tested |
| Vertical render + QC | `src/render.mjs` | Implemented; encode tests gated |
| Pipeline orchestrator | `src/pipeline.mjs` | Implemented, tested |
| Publishing schedule | `src/schedule.mjs` | Implemented, tested |
| YouTube OAuth + upload | `src/youtube.mjs` | Implemented; **not yet authorised** |
| Analytics collection | `src/analytics.mjs` | Implemented; **no data until authorised** |
| Read-only ops API | `apps/matrix-api/shorts-routes.mjs` | Implemented, tested |

## The rights gate

Copyright is a production gate, not a formality. `src/rights.mjs` is **fail-closed**: anything it cannot positively prove is cleared is treated as not cleared.

Rights statuses, least to most permissive:

- `unknown` — no decision recorded. Never publishable.
- `RED` — known to be prohibited. Never publishable.
- `AMBER` — a decision exists but is conditional or incomplete. Never publishable until upgraded to `GREEN` with evidence.
- `GREEN` — cleared for the intended use, with evidence.

A `GREEN` decision is only honoured when it carries **all** of:

1. at least one evidence reference (a licence, permission or written grant);
2. a `permittedPlatforms` list that includes `youtube`;
3. an explicit `monetisationAllowed` boolean;
4. a non-expired `validUntil`, if one is recorded.

Independently of status, the **source class** must be `licensed` or `owner-produced`. A `GREEN` record over `streaming-capture`, `drm-bypass` or `unknown` footage is still blocked, because the acquisition itself would be unlawful.

Nothing in this repository scrapes streaming services, bypasses DRM, downloads unauthorised copies, or assumes that publicly accessible footage is free to reuse.

### Current rights posture

All 33 seeded candidates carry `rights.status: "unknown"` and `sourceClass` unset. **Zero fights are publishable today.** That is the correct state: the archive is a discovery index, not a clearance record.

## The approval gate

A clip cannot be uploaded unless, at the moment of upload:

- the fight is `verified` and has scene boundaries and cleared media;
- the rendered clip passed quality control;
- `clip.approval.approved === true` **and** `clip.approval.approvedBy` names a human.

Approval is never granted automatically. `prepareClip()` stops at `awaiting_approval` and waits.

## The pipeline

`src/pipeline.mjs` implements the workflow in order, with every gate a hard stop:

1. identify the next fight in chronological order
2. verify the episode and fight reference
3. confirm the source media is lawfully available for the intended use
4. identify the fight's scene boundaries
5. extract a vertical segment
6. produce a 9:16 Short (1080×1920, H.264/AAC)
7. captions and sound treatment where permitted
8. generate an original title and description
9. run video and audio quality checks
10. **submit for approval** (human gate)
11. upload via the authorised connection
12. record video id, URL and status
13. monitor performance and record analytics

Steps 1–9 run without human input. Step 11 requires step 10 to have passed.

### Render specification

- 1080×1920, 9:16, H.264 High@4.1, `yuv420p`, 30 fps, CRF 20.
- Centre-weighted crop (not blur-pad): anime fight framing is centre-composed, so a centre crop keeps the action.
- Audio: AAC 192 kbps, 48 kHz stereo, normalised to −14 LUFS integrated with a −1.5 dBTP ceiling (the YouTube reference).
- Duration: 8–60 s. A scene shorter than 8 s **fails** rather than being looped to pad it.
- A source with no audio stream is rejected: clean audio is required.

### Quality control

`qualityControl()` measures the rendered file with `ffprobe` and `loudnorm`, and fails the clip unless every check passes: file exists, has video, has audio, is exactly 1080×1920, is `yuv420p`, duration in range, duration matches the scene, bitrate is sane, loudness is measured and in band, true peak is safe.

## The schedule

Three slots per day in **Africa/Lagos** (UTC+1, no DST): **09:00, 15:00, 21:00**.

This is an operating cadence, not a claim about YouTube's algorithm. The schedule is a **ceiling, not a quota**: `publishableNow()` is bounded by the daily target, the number of approved clips available, and the number of unused slots that have already passed. If fewer than three approved, rights-cleared clips exist, fewer are published.

## Duplicate prevention and retries

- A fight with a publish record carrying a `videoId` is never selected again.
- Failed jobs retry with exponential backoff (1 min doubling, capped at 1 h) up to `MAX_ATTEMPTS = 3`, then are marked `exhausted`.
- The ledger is written atomically (temp file → `fsync` → `rename`). A corrupt ledger **throws** rather than silently resetting to empty and re-publishing everything.

## Secrets

- OAuth client secrets and refresh tokens are read from the environment / secrets system at call time.
- They are **never** written to the ledger, job records, logs or source.
- Every error message passes through `redact()` before it can escape.
- No password is ever requested, accepted or stored.
- Scopes are limited to `youtube.upload`, `youtube.readonly` and `yt-analytics.readonly`.

## Operations API

All routes sit behind the existing founder Cloudflare Access guard and are read-only:

- `GET /api/shorts/naruto-fights` — catalogue and next eligible fight
- `GET /api/shorts/ops` — channel, schedule, current fight, queue, rights posture, ledger summary
- `GET /api/shorts/publishes` — publishing history
- `GET /api/shorts/analytics` — collected analytics snapshots

The ledger path defaults to `apps/naruto-fight-archive/.runtime/operations.json` and is overridable with `RADARMATRIX_SHORTS_STORE`.

## Console dashboard

`apps/matrix-console/src/ShortsDashboard.tsx` renders the operational panel at `/shorts` (nav: **Naruto Shorts**). It reads the three ops routes and shows: YouTube connection status, connected channel, current episode and arc, fight-scene queue, next fight to process, clips awaiting review, approved clips, published Shorts, failed jobs, daily publishing count, rights posture, publishing history and analytics. It is read-only — it never triggers a render or an upload.

## Tests

```bash
npm run test:naruto-shorts     # rights, queue, store, schedule, pipeline gates, route guard
npm run test:naruto-render     # real ffmpeg encode + ffprobe QC (needs video encoding permitted)
node --test tests/naruto-fight-archive.test.mjs
```

The render tests are gated behind `RADARMATRIX_ALLOW_VIDEO_ENCODE=1` because they encode real video. They are **skipped, not faked**, where encoding is not permitted.

## ⚠️ Repository visibility

`stayAKTiV/RADARMatrix` is currently **public** (`private: false`). The brief describes RADARMatrix as private infrastructure. Visibility has **not** been changed by this work — that is an owner decision — but it should be reviewed before any rights evidence, licence references or channel credentials are committed.

## Caption format

Every Short's caption (and title) follows one channel-wide format:

```
Shipudden 1| Naruto 対 Sasuke
```

i.e. the season/episode label, a pipe, the first ninja, the Japanese word for
"versus" (対), then the second ninja. It is built by `buildCaption()` in
`src/pipeline.mjs` from the fight's `episodeStart` and `combatants`, in the order
the catalogue records them. The label and the versus word are constants
(`CAPTION_LABEL`, `CAPTION_VERSUS_JA`) so the channel can be re-branded in one
place. The caption is also exposed on `GET /api/shorts/ops` as
`current.caption` and shown on the dashboard.

## Target channel

The engine publishes to **AKASTUKI🌀** — channel ID `UCFDEl--Hs9d3M3I8oPXzOSA`
(https://www.youtube.com/channel/UCFDEl--Hs9d3M3I8oPXzOSA).

The identity was read by the operator from the connected Google account
(`g.ciza.g@gmail.com`) through the Windsor.ai connector and recorded in the
ledger with `scripts/record-youtube-channel.mjs`:

```bash
node scripts/record-youtube-channel.mjs \
  --channel-id UCFDEl--Hs9d3M3I8oPXzOSA \
  --title "AKASTUKI🌀" \
  --url https://www.youtube.com/channel/UCFDEl--Hs9d3M3I8oPXzOSA \
  --subscribers 15 --public-videos 0 --total-views 5 \
  --verified-by ANZENGE --source "windsor.ai (g.ciza.g@gmail.com)"
```

**The granted OAuth scopes have not been independently verified.** The Windsor
connector does not expose the token scope list, so the ledger records
`identityVerified: true` and `scopesVerified: false`, and the dashboard shows
"Upload scope verified: no". The two are recorded separately on purpose: a
channel identity does not prove the grant carries `youtube.upload`. Run
`scripts/youtube-verify-channel.mjs` with a real access token to close that gap.

## Running the engine

```bash
node scripts/naruto-shorts-tick.mjs          # one worker tick, dry run
node scripts/naruto-shorts-tick.mjs --json   # same, machine-readable
```

The tick evaluates every gate and records every block in the ledger. It never
uploads: publishing is disabled in the catalogue, and the script requires both
`publishingEnabled: true` and an explicit `--allow-upload` before it will pass a
client to the pipeline.

## Current state

- 33 opening-arc candidates (episodes 1–32), all `research_pending`, all rights `unknown`.
- No licensed source media is present, so no clip can be rendered.
- Target channel recorded: AKASTUKI🌀 (`UCFDEl--Hs9d3M3I8oPXzOSA`), identity verified by the operator; OAuth scopes not independently verified.
- No upload has been attempted. Publishing remains disabled.
- The YouTube Data API quota on the connector is exhausted until midnight Pacific (~08:00 UTC+1 on 25 Dec 2026), so any channel read or upload must wait for the reset.
