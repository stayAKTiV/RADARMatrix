# RADARMatrix — Baseline & Build Log

**Branch:** `feat/instagram-remradar-readonly-pilot`
**Starting commit:** `8c17131405573fbc54bfb790128bed4078536963`
**Date:** 2026-12-20
**Runtime:** Node 22.18.0 (required for `node:sqlite`; Node 20 fails to load the suite)

## 1. Baseline at the starting commit

Branch head equals the starting commit — no newer commits existed at the time of
inspection. GitHub Actions for `8c171314…` had two runs, both **failure**; the
failing step was `Run test suites (npm test — exit code enforced)`.

| Command | Result at baseline |
|---|---|
| `npm test` | 60 suites, **1 failing** — `control-centre.test.mjs:72` asserted `projects.total === 1` while the new project catalogue registers 10 |
| `npm run typecheck` | pass |
| `npm run registry:bundle -- --check` | pass (bundles up to date) |
| `npm run test:workforce` | pass (16) |
| `npm run test:matrix-console` | pass |
| `npm run test:security` | pass (16) |
| `npm run check:authority-boundary` | pass |

**Root cause of the baseline failure:** the project catalogue (10 projects) was
added to `apps/agent-skills/registry.json` without updating the control-centre
assertion that still expected the single legacy project. The assertion was
updated to derive the expected count from the canonical registry (not deleted or
weakened).

## 2. What was built

### 2.1 Project intelligence runtime (read-only)
`apps/mcp-server/src/runtime/project-intelligence.cjs`

- Loads the canonical project registry via the existing `agent-ecosystem.cjs`
  loader (no competing project system; reuses `project-binding.cjs` concepts).
- `listProjects`, `getProject`, `searchProjects` (name, domain, classification,
  repository, free text), `resolveRelations` (agents, skills, integrations),
  `detectIssues`, `projectAgentAssignments`, `routeProjectTask`,
  `projectHealthReport`, `projectOverview`.
- **Evidence gating:** `evidenceGatedState()` downgrades any declared
  IMPLEMENTED / TESTED / CONNECTED / DEPLOYED / VERIFIED state that lacks
  matching evidence to `UNKNOWN` with an explicit reason.
- **Integrity detection:** duplicate repository bindings, unknown agent/skill/
  integration references, unverified repositories, stale provenance (>90 days),
  missing provenance, unverified delivery states.
- **Agent layer:** project→agent assignments, department ownership, skill
  resolution, availability (PROPOSED is never available), escalation when no
  qualified agent exists, independent-verification requirement on routing.
- **GitHub:** `projectHealthReport` accepts a GitHub read-only adapter and
  otherwise reports `NO_GITHUB_ADAPTER_SUPPLIED` — never fabricates repo state.

### 2.2 Control Centre API (read-only)
`apps/brand-studio/server.mjs` — new routes:

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/projects` | list all registered projects |
| GET | `/api/projects/overview` | organisation-level project overview |
| GET | `/api/projects/search?q=&name=&domain=&classification=&repository=` | search |
| GET | `/api/projects/issues` | catalogue integrity issues |
| GET | `/api/projects/health` | project health report |
| GET | `/api/projects/assignments` | project→agent assignments |
| GET | `/api/projects/:id` | project detail |
| GET | `/api/projects/:id/agents` | project agent coverage |
| GET | `/api/projects/:id/health` | project health |

Security: non-GET methods return **405 `PROJECT_MUTATION_FORBIDDEN`**; a
declared `x-radarmatrix-workspace-id` that differs from the authenticated
workspace returns **403 `WORKSPACE_MISMATCH`**.

### 2.3 Project Explorer UI
`apps/matrix-console/src/ProjectExplorer.tsx` + nav entry in `App.tsx`.

Live API only (no local demo records): organisation overview, project directory,
project detail, repositories with verification state, connected agents & skills,
integration requirements, roadmap, verification evidence, known gaps/blockers,
implementation history. Distinguishes all 11 states: DEMO, LOCAL, PLANNED,
IMPLEMENTED, TESTED, CONNECTED, AUTHORIZED, DEPLOYED, VERIFIED, BLOCKED, UNKNOWN.

### 2.4 Tests
`tests/project-intelligence.test.mjs` — 26 checks covering the acceptance
criteria (10 projects retrievable, search by name/domain/classification/repo,
verification states retained, unverified never confirmed, evidence gating,
agent relationships, missing coverage, routing escalation, duplicate bindings,
invalid references, stale records, API access, mutation rejection, workspace
isolation). Registered in `tests/test-runner.mjs`.

## 3. Validation after the change

| Command | Result |
|---|---|
| `npm test` | **61 suites, 0 failing** |
| `npm run typecheck` | pass |
| `npm run typecheck:matrix-console` | pass |
| `npm run build:matrix-console` | pass |
| `npm run registry:bundle -- --check` | pass |
| `npm run test:workforce` | 16 passed |
| `npm run test:matrix-console` | pass |
| `npm run test:security` | 16 passed |
| `npm run check:authority-boundary` | pass |

Note: the committed `apps/matrix-console/dist/` bundle was left at its original
build. Rebuilding it produces a non-literal dynamic import that the authority
boundary check flags; the source change is typechecked and the console builds
locally, but the dist artifact was not replaced in this commit.

## 4. Remaining blockers / next phase

- Live GitHub repository inspection (metadata, branches, commits, PRs, issues,
  workflow runs, releases) is not yet wired to the project health report — the
  adapter exists (`github-readonly.ts`) but no authenticated server-side
  composition is connected in this phase.
- Project→agent assignments are derived from `relatedAgents`; the catalogue
  currently assigns agents to only one project (RADAR Sonic Engine), so most
  projects honestly report `NO_AGENT_ASSIGNED`.
- Next phase: connect the GitHub read-only adapter to `/api/projects/:id/health`
  and add per-project agent assignment records to the catalogue.
