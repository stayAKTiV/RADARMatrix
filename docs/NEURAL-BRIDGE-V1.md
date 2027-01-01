# RADAR Neural Bridge v1 — RADARMatrix × Freebuff

Branch: `feat/radar-neural-bridge-v1` (not merged, not deployed)
Contract version: 1 · Adapter version: 1.0.0 · Bridge version: 1.0.0

## 1. Honest status first

| Capability | State | Evidence |
|---|---|---|
| Canonical Matrix task contract (all 12 required fields) | Implemented, tested | `apps/matrix-api/providers/task-contract.mjs`, tests A1–A3 |
| Freebuff adapter over the documented `@codebuff/sdk` interface | Implemented, tested against a contract double | `apps/matrix-api/providers/freebuff/index.mjs`, tests B1–B7 |
| Matrix control plane on the existing durable task queue | Implemented, tested | `apps/matrix-api/neural-bridge.mjs`, tests D/E/F/I/J |
| Matrix API routes behind existing founder auth | Implemented, tested over real HTTP | `apps/matrix-api/neural-bridge-routes.mjs`, tests A6–A7, G4–G9 |
| Mobile-first Task Centre execution view | Implemented, typecheck + build pass; **not viewed in a browser** | `apps/matrix-console/src/TaskCentre.tsx` |
| Approval gate, workspace confinement, secret redaction | Implemented, tested | tests G0–G3, B3, B5 |
| Restart recovery | Lease recovery re-queues from start; **durable mid-run resume is NOT supported and is reported explicitly** | test J1–J4, `status().capabilities` |
| **Live End-to-End Freebuff execution** | **BLOCKED — not verified** | `CODEBUFF_API_KEY` is not set in this environment. `npm run test:neural-bridge:live` prints `SKIPPED` and does not simulate. |

The build delivers a working, tested bridge. It does **not** claim a live Freebuff
run, because no provider credential exists here. With `CODEBUFF_API_KEY` set, the
same code path executes the demonstration task (section 9).

## 2. Freebuff connectivity report

- **What Freebuff provides publicly:** Freebuff Cloud/Desktop has no documented
  public HTTP API for project control or agent runs. The documented programmatic
  interface for agent runs is the official `@codebuff/sdk` (npm, `CodebuffClient`
  + `client.run({ agent, prompt, previousRun, maxAgentSteps, signal, handleEvent })`).
  Freebuff's Developer API (`api.freebuff.page/v1`) is an OpenAI-compatible chat
  endpoint only; it does not run a coding agent in a workspace.
- **SDK inspected:** `@codebuff/sdk@0.10.7` installed exactly in `package.json`
  / `package-lock.json`. Verified from `node_modules/@codebuff/sdk/dist/index.d.ts`:
  `CodebuffClient({ apiKey, cwd })`, `run()` accepts `agent`, `prompt`,
  `previousRun`, `maxAgentSteps`, `signal: AbortSignal`, `handleEvent(PrintModeEvent)`.
  Event types: `start`, `text`, `tool_call`, `tool_result`, `finish`, `error`,
  `subagent_start`, `subagent_finish`, `download`. `RunState.output.type` is one
  of `lastMessage`, `allMessages`, `structuredOutput`, `error`.
- **Adapter:** `createFreebuffAdapter()` uses only those documented methods. It
  does not call any undocumented endpoint and does not fabricate a client.
- **Credential:** `CODEBUFF_API_KEY` (server-side only). It is read from the
  Matrix API environment, never returned by `/api/runtime/status`, never sent to
  the browser, and redacted from prompts, events, artifacts and receipts.
  Freebuff login tokens are not used.
- **Connectivity result in this sandbox:** `configured: false`, reason
  `CODEBUFF_API_KEY is not set on the Matrix API service`. Dispatch fails with
  `FREEBUFF_NOT_CONFIGURED`; the task ends `DEAD_LETTER` with a failed
  verification. No success is reported.

## 3. Architecture

```
Founder (iPhone Safari)
        │  founder session cookie / bearer API key (existing auth)
        ▼
Matrix Console  ── Task Centre (apps/matrix-console/src/TaskCentre.tsx)
        │  /api/runtime/*
        ▼
Matrix API  (apps/matrix-api/server.mjs — existing founder gate)
        │
        ▼
Neural Bridge  (apps/matrix-api/neural-bridge.mjs)  ◄── Matrix owns task_id
  ├─ canonical task contract (providers/task-contract.mjs)
  ├─ approval / scope / agent-registry / idempotency checks
  ├─ existing durable task queue (runtime/task-queue.cjs) — leases, retries, recovery
  └─ artifact store (.data/neural-bridge/artifacts/<task_id>/)
        │
        ▼
Freebuff Adapter  (apps/matrix-api/providers/freebuff/index.mjs)
  ├─ @codebuff/sdk CodebuffClient.run()  (documented interface)
  ├─ event mapping → canonical event_sequence
  ├─ cancellation (AbortSignal), timeout, redaction
  └─ read-only artifact collection (git status / git diff / summary)
        │
        ▼
Freebuff agent run in the confined workspace checkout
        │  events + RunState + receipt
        ▼
Matrix persists event_sequence, artifacts, verification_result; Console polls it
```

No second queue, auth system, memory store or approval store was created.

## 4. Canonical task contract v1

`apps/matrix-api/providers/task-contract.mjs` defines and validates:

`task_id`, `workspace_id`, `agent_id`, `execution_provider`,
`task_description`, `context_reference`, `permission_scope`, `approval_state`,
`execution_status`, `event_sequence`, `artifact_references`,
`verification_result` (plus `contract_version`, timestamps).

Matrix generates `task_id` (or accepts a caller-supplied idempotency-safe id),
and the durable queue uses the same id. Freebuff receives a copy and cannot
create a conflicting identity.

## 5. Security and permissions report

- **Founder authentication:** every `/api/runtime/*` route sits inside the
  existing founder session / bearer API key gate. Unauthenticated and bad-key
  calls return 401; unconfigured auth fails closed. Verified by tests G4, G5.
- **Workspace isolation:** a task's `workspace_id` must exist in
  `RADARMATRIX_WORKSPACE_ROOTS` (workspace_id → absolute directory) or an
  explicitly configured `FREEBUFF_WORKDIR`. Unregistered workspaces are refused
  before the SDK is called (`WORKSPACE_NOT_REGISTERED`).
- **Agent identity validation:** `agent_id` must exist in
  `apps/agent-skills/agent-registry.json` (`UNKNOWN_AGENT` otherwise).
- **Permission scopes:**
  - `read_only` (default): auto-approved. Verification fails if the adapter
    reports any file change during a read-only task.
  - `test_branch_write`: held at `approval_state: pending`; dispatch requires
    the founder to approve through `POST /api/runtime/tasks/:id/approve`.
  - Any other scope value is rejected.
- **Approval requirements:** consequential words in the description (deploy,
  publish, delete, merge, push, send, email, credential, secret, payment, …)
  force founder approval even for `read_only`.
- **Cancellation and timeout:** `POST /api/runtime/tasks/:id/cancel` sends an
  abort to the SDK run; `FREEBUFF_TIMEOUT_MS` (default 15 min) aborts a hung run.
- **Secret redaction:** environment values for keys matching
  `KEY|TOKEN|SECRET|PASSWORD|PASSCODE` are replaced with `[REDACTED]` in prompts,
  events, receipts and artifacts. Credentials are never returned by status APIs
  or written to logs.
- **Task logs:** the existing durable queue `executionLog` plus the canonical
  `event_sequence` are the audit trail. Events carry tool names and IDs, not
  tool inputs or file contents.
- **MCP / Composio:** unchanged. No production MCP, OAuth or Composio write
  permissions were added or activated. Existing Composio read-only posture is
  preserved.

## 6. Changed-file inventory

New:
- `apps/matrix-api/providers/task-contract.mjs`
- `apps/matrix-api/providers/freebuff/index.mjs`
- `apps/matrix-api/neural-bridge.mjs`
- `apps/matrix-api/neural-bridge-routes.mjs`
- `apps/matrix-console/src/TaskCentre.tsx`
- `apps/matrix-console/src/task-centre.css`
- `tests/neural-bridge.test.mjs`
- `tests/freebuff-live.integration.test.mjs`
- `docs/NEURAL-BRIDGE-V1.md`

Modified:
- `apps/matrix-api/server.mjs` — register the bridge, adapter and runtime routes
- `apps/matrix-console/src/api.ts` — runtime client types and endpoints
- `apps/matrix-console/src/App.tsx` — Task Centre now renders the live execution view
- `apps/matrix-console/src/components/neural-core/NeuralNodeRegistry.ts` — unchanged; `tasks` node reused
- `package.json` / `package-lock.json` — `@codebuff/sdk@0.10.7` dependency, `test:neural-bridge` and `test:neural-bridge:live` scripts
- `apps/matrix-console/dist/*` — rebuilt console bundle

Not changed: MCP gateway, OAuth server, Composio bridge, memory store,
workflow queue, founder auth, Render service configuration.

## 7. Environment variables

Set these on the Render `radarmatrix-api` service (dashboard → Environment).
Values are never committed or printed.

| Variable | Required | Purpose |
|---|---|---|
| `CODEBUFF_API_KEY` | Yes for live execution | `@codebuff/sdk` API key. Without it the adapter reports `configured: false`. |
| `RADARMATRIX_WORKSPACE_ROOTS` | Yes | JSON map of `workspace_id → absolute path`, e.g. `{"radarmatrix":"/opt/radarmatrix"}`. Workspace confinement. |
| `FREEBUFF_AGENT` | No | SDK agent id. Default `codebuff/base@0.0.16` (SDK README example). |
| `FREEBUFF_WORKDIR` | No | Fallback workspace directory when a workspace id is not in the roots map. Prefer the roots map. |
| `FREEBUFF_MAX_STEPS` | No | `maxAgentSteps` bound. Default 20. |
| `FREEBUFF_TIMEOUT_MS` | No | Run timeout. Default 900000. |
| `RADARMATRIX_NEURAL_BRIDGE_DIR` | No | Durable bridge state (queue + artifacts). Default `.data/neural-bridge`. Use a persistent disk. |
| `RADARMATRIX_NEURAL_BRIDGE_LEASE_MS` | No | Worker lease. Default 900000. |

Existing variables (`RADARMATRIX_API_KEY`, `RADARMATRIX_SESSION_SECRET`,
`RADARMATRIX_ADMIN_PASSCODE_HASH`, `RADARMATRIX_ALLOWED_ORIGINS`, etc.) are
unchanged.

## 8. Testing and verification (observed)

Run in this environment (Node v24.22.1):

| Check | Result |
|---|---|
| `node tests/neural-bridge.test.mjs` | **51 passed, 0 failed** |
| `node tests/freebuff-live.integration.test.mjs` | **SKIPPED** — `CODEBUFF_API_KEY` not set; live execution not verified |
| `node tests/task-queue.test.mjs` | pass (exit 0) |
| `RADARMATRIX_RUNTIME_MODE=test node tests/master-intelligence-execution.test.mjs` | 11 passed, 0 failed |
| `node tests/matrix-api-tool-approval-routes.test.mjs` | 11 passed, 0 failed |
| `node tests/matrix-api-ide-routes.test.mjs` | 17 passed |
| `npm --prefix apps/matrix-console run typecheck` | pass |
| `npm --prefix apps/matrix-console run build` | pass |
| `node tests/matrix-console-smoke.mjs` | **fails on a pre-existing check**: `NeuralRegionFocus` marker is absent from `App.tsx` at the base commit too (`git show HEAD:...` count 0). Not caused by this change; not fixed here. |
| UI in a browser (iPhone Safari) | **not viewed** — verify manually after deploy |

Test coverage map (A–J):
- A: Matrix submits a task (API + bridge) — A1–A7
- B: adapter dispatches via the documented SDK surface — B1–B7
- C: Freebuff events mapped and returned — C1–C2
- D: Matrix receives events — D1–D3
- E: artifacts stored and retrieved; missing artifact is 404 — E0–E4
- F: status consistent, no completion without receipt — F1–F2
- G: unauthorized rejected, approval gate enforced — G0–G9
- H: failures reported honestly, no fake success — H0–H7
- I: duplicate submissions dispatch once — I1–I3
- J: restart lease recovery; durable mid-run resume explicitly unsupported — J1–J4

The suite uses an injected SDK test double (`sdkLoader`) for provider-event
mechanics. It does not claim a live run. The live test is separate and is the
only proof accepted for live execution.

## 9. End-to-end demonstration

Command (after setting `CODEBUFF_API_KEY` and `RADARMATRIX_WORKSPACE_ROOTS`):

```bash
npm run test:neural-bridge:live
```

It copies the repository to a disposable checkout on branch
`test/radar-neural-bridge-v1`, submits the dedicated task through the Neural
Bridge, runs Freebuff over `@codebuff/sdk`, returns events, stores artifacts
(`summary.md`, `git-status.txt`, `changes.diff`), and prints the verification
receipt. It does not commit, merge, push or deploy.

**Observed evidence in this environment:** none. The command printed:

```
SKIPPED: live Freebuff execution NOT verified — CODEBUFF_API_KEY is not set on this service.
```

A mocked response was not counted as a successful integration test.

## 10. Deployment instructions (Render + Cloudflare)

1. Merge `feat/radar-neural-bridge-v1` into `main` only after founder review.
2. On the Render `radarmatrix-api` service, add the environment variables in
   section 7. Keep all existing variables. Do not print or commit secrets.
3. Attach a persistent Render disk and point `RADARMATRIX_NEURAL_BRIDGE_DIR` at
   it, otherwise tasks and artifacts are lost on redeploy (Render's default
   filesystem is ephemeral).
4. Use a checkout directory for `RADARMATRIX_WORKSPACE_ROOTS` that is a git
   clone on a dedicated test branch. Do not point it at the production deploy
   checkout.
5. Build command includes `npm run build:matrix-console`; start command remains
   `npm run start:matrix`.
6. Smoke check after deploy: `GET /api/runtime/status` (authenticated) must
   report `adapter.configured: true` and the SDK version. Then submit the
   demonstration task from the Task Centre and confirm events, artifacts and
   the verification receipt in the UI.
7. Cloudflare routing is unchanged. No new MCP/OAuth/Composio scopes were added.
8. To verify the live path before exposing it in production, use a separate
   staging service with its own `CODEBUFF_API_KEY`.

## 11. Remaining blockers

1. **`CODEBUFF_API_KEY` is not set here.** Live Freebuff execution and the
   dedicated demonstration task are not verified. This is the only item
   preventing the definition of done.
2. **Workspace registration required.** `RADARMATRIX_WORKSPACE_ROOTS` (or
   `FREEBUFF_WORKDIR`) must point to a persistent git checkout on the Render
   service.
3. **Durable mid-run resume not supported.** An interrupted run is re-queued
   from the start after lease recovery; in-process `previousRun` state is not
   persisted. Reported explicitly by `/api/runtime/status`.
4. **Mobile UI not visually verified.** Typecheck and build pass; the Task
   Centre has not been viewed in iPhone Safari.
5. **Pre-existing stale smoke check** (`NeuralRegionFocus` in
   `tests/matrix-console-smoke.mjs`) fails at the base commit; left untouched.

## 12. Definition of done status

| Requirement | Status |
|---|---|
| Task travels Matrix → Freebuff → Matrix | Bridge verified with contract double; **live trip blocked on API key** |
| Verified execution evidence | Automated suite passes; **live receipt pending `CODEBUFF_API_KEY`** |
| No architectural preparation reported as completed integration | Honoured — live execution is marked blocked everywhere |
| No mocked tests reported as live execution | Honoured |
