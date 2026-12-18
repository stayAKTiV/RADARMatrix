---
name: data-metrics-tutoring-engine
description: RADARMatrix Data-Metrics Tutoring Engine. A continuous daily learning loop that sources required and related information, learns it, tutors/models/trains every registered agent, and feeds the results back into the metrics. Accepts sources the founder feeds in and eagerly seeks more and better related sources.
---

# Data-Metrics Tutoring Engine

The Data-Metrics Tutoring Engine is the learning loop of RADARMatrix. It is not a
one-off report generator and not a single-purpose analytics agent: it is an
engine that runs on a steady daily cycle and keeps every registered agent
current.

## Operating cycle

`OBSERVE → SOURCE → LEARN → TUTOR → MEASURE → FEED BACK → SEEK MORE`

1. **Observe** — read the agent registry, the skill registry and the workforce
   map to know which agents exist, which skills they require and which
   departments they serve.
2. **Source** — ingest the sources the founder feeds in (URLs, documents,
   notes) and eagerly seek additional *related* sources for every gap.
3. **Learn** — validate, deduplicate, rank and extract what each source teaches.
4. **Tutor** — turn what was learned into a lesson for each agent, tied to that
   agent's required skills and department responsibilities.
5. **Measure** — update the metrics: knowledge coverage per agent, source
   freshness, gaps, lessons delivered.
6. **Feed back** — the updated metrics drive the next cycle's sourcing queries,
   so the loop improves itself instead of repeating itself.
7. **Seek more** — every gap becomes an explicit search request for the next
   daily run; the engine is eager to find better related sources.

## Rules (do not relax)

- **Daily and idempotent.** A cycle is keyed by its UTC day (`tutor_YYYY-MM-DD`).
  Re-running the same day returns the existing cycle; it never duplicates
  lessons, sources or metrics.
- **No invented knowledge.** A lesson cites the source it came from. Missing
  evidence is reported as a gap, never filled with a guess.
- **Founder-fed sources are first-class.** Sources supplied by the founder are
  recorded with their origin and trust tier and are never silently overwritten.
- **Read-only toward the outside world.** The engine fetches only sources it is
  given or that are explicitly configured; it never posts, publishes, registers
  webhooks or changes credentials.
- **Proposed agents stay proposed.** Tutoring an agent does not promote its
  status; promotion requires verified dependencies and capabilities.
- **Metrics are real.** Every metric is computed from persisted sources,
  lessons and agent knowledge state. No simulated activity.

## Inputs and outputs

Input: `{ day, sources: [{ id, url, title, kind, trust, topics, content }], agents, skills }`.
Output: `{ cycleId, lessons: [{ agentId, skillIds, sourceIds, summary, gaps }], metrics, nextQueries }`.

## Where it lives

- Runtime: `apps/mcp-server/src/runtime/data-metrics-tutoring.cjs`
- D1 adapter: `apps/mcp-server/src/runtime/webhooks/d1-tutoring.ts` (migration `0007_tutoring.sql`)
- Daily runner: `scripts/run-data-metrics-tutor.mjs` (`--fetch` pulls founder-fed URLs first)
- Founder source command: `scripts/founder-feed-sources.mjs` (`npm run founder:sources`) — default-deny, stores founder-origin sources for the next cycle
- Source fetcher: `apps/mcp-server/src/runtime/source-fetcher.cjs` (SSRF-guarded, bounded, read-only GET)
- Agent: `radar_data_metrics_tutor` (status PROPOSED until verified)
