# Event Gateway — Worker Bundle Compatibility (Phase F)

## Problem found and fixed

The event-gateway Worker entry imported the agent runtime, whose registry
modules read JSON files with `node:fs` — some at **module load time**. In
Workerd this meant:

1. **Cold-start crash**: `__dirname` does not exist in the Worker bundle, so
   top-level path constants (`agent-routing.cjs`, `agent-ecosystem.cjs`,
   `integration-catalogue.cjs`, `llm-providers.cjs`) threw at import.
2. **Executor unusable in Workers**: registry and skill resolution required
   host files, so the deterministic agent-plan executor could not run in
   Workerd at all.

## Fix (behavior-preserving for Node)

- Registry paths are now computed **lazily** inside functions in all four
  modules; importing them no longer touches `__dirname` or the filesystem.
- `agent-routing.cjs` loads its registry **lazily** and supports validated
  injection via `setRegistry()` (trusted composition root only; `null`
  restores the Node file-backed default).
- `agent-ecosystem.cjs` `resolveSkill()` accepts an injected registry and
  returns the skill **file path as a lazy getter** — metadata consumers never
  touch the filesystem.
- `agent-adapters.cjs` accepts injected `skillRegistry` (and already accepted
  `registry`/`catalogueData`), so adapters plan with no filesystem defaults.
- Registries are **bundled into the Worker at build time**:
  `scripts/bundle-worker-registries.mjs` generates
  `src/runtime/webhooks/bundled-registries.ts` from the source JSON
  (`npm run registry:bundle`; parity is tested in `tests/worker-bundle.test.mjs`).
- The worker entry configures bundled routing and passes bundled registries
  through gateway context → router → dispatch → engine, so no runtime
  filesystem access occurs.

## Verified in real Workerd (`npm run test:event-gateway-worker-local`)

Against `wrangler dev --local` with local D1:

| Check | Result |
| --- | --- |
| Bundled executor route | ✅ PLANNED, `modelInvoked:false`, verification passed, 6 skills resolved |
| Full pipeline (route → dispatch → D1 task → execute) | ✅ routed to `radarforge_engineering_orchestrator`, task COMPLETED in Workerd |
| Production entry cold start | ✅ boots without crash |
| Production signed GitHub webhook | ✅ 202 ACKNOWLEDGED + durable task row |
| Replayed delivery | ✅ 200 duplicate, no second task |
| Invalid signature | ✅ 401 |

Node verification: 47 suites passing, including bundled-registry parity with
the source JSON files.

## Owner wiring decision (still required)

`registeredExecutors` in `event-gateway-executors.ts` intentionally remains
**empty** — the consumer still fails closed with `NO_EXECUTOR_CONFIGURED`.
The compatibility path is now reviewed and tested; to enable the deterministic
planner executor, wire:

```ts
import { createBundledAgentPlanExecutor } from "./event-gateway-executor.ts";

export const registeredExecutors = {
  "agent.plan": createBundledAgentPlanExecutor(),
};
```

This executor is deterministic only: it produces plans with
`modelInvoked:false` and performs no side effects. High-impact tasks still
wait at the founder approval gate. Wiring is an owner decision — no
deployment, route, or activation change is included in this work.

## Re-verify after registry changes

```bash
npm run registry:bundle          # regenerate bundled registries
npm test                         # parity + injection suites
npm run test:event-gateway-worker-local  # real Workerd verification
```
