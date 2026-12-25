# Event Gateway — Owner Setup & Provisioning

Status of this subsystem (honest separation):

| State | Value |
| --- | --- |
| Implemented locally | Yes — gateway, D1 adapters, Worker entry, migrations |
| Tested locally | Yes — Node test suite incl. SQLite-backed D1 shim |
| Typechecked | Yes — `npm run typecheck` |
| CI verified | Pending — CI workflows are a separate milestone |
| Cloudflare resources | **Provisioned** — dedicated staging D1 and dispatch/DLQ queues |
| Remote D1 schema | **Verified** — migrations 0002 and 0003 applied to the dedicated database |
| Worker bindings | **Configured in repo** — not deployed or remotely verified |
| Cloudflare deployed | **No** |
| Live webhook verified | **No** |
| 24/7 processing verified | **No** |
| Activation | **Disabled** — `EVENT_GATEWAY_ENABLED=false`; Cron remains commented |

The staging resources are D1 `radarmatrix-event-gateway` (`25764bec-1bb3-48ec-bd94-de8a61e10133`), Queue `radarmatrix-agent-dispatch`, and DLQ `radarmatrix-agent-dispatch-dlq`. They are separate from Worker `radarmatrix-durable-execution-staging`, D1 `radarmatrix-staging`, and R2 `radarmatrix-artifacts-staging`. The Event Gateway D1 records `0002_event_gateway.sql` and `0003_agent_operations.sql`; it intentionally does **not** contain `0001_durable_execution.sql`.

## Architecture recap

> Worker bundle compatibility: the executor and routing now run inside
> Workerd with bundled registries (no node:fs at runtime). See
> [event-gateway-worker-compatibility.md](event-gateway-worker-compatibility.md)
> for verification results and the owner wiring snippet.

- **Ingress**: `POST /webhooks/:provider` on the event-gateway Worker
  (`wrangler.event-gateway.toml`). Provider verification follows official
  schemes only (GitHub HMAC-SHA256, generic HMAC + timestamp window,
  Telegram secret token, Discord Ed25519 interactions).
- **Durable ledger**: D1 tables from `migrations/0002_event_gateway.sql`
  (`webhook_events`, `webhook_idempotency_keys`, `webhook_audit_events`,
  `agent_tasks`, `agent_task_events`, `webhook_delivery_attempts`,
  `agent_dead_letters`, `agent_schedules`). D1 is the source of truth;
  queue messages are delivery triggers only. A verified routable ingress sends
  `{taskId,eventId}` to `EVENT_QUEUE` after durable task creation. If send fails,
  ingress returns a retryable 503; a duplicate provider delivery re-signals the
  existing D1 task rather than creating a second task. Queue transport is not
  authoritative for task state.
- **Agent operations (Phase D)**: `migrations/0003_agent_operations.sql`
  adds `agent_heartbeats` (actual operational modes: DISABLED, IDLE,
  MONITORING, READY, BUSY, WAITING_APPROVAL, DEGRADED, FAILED),
  append-only `system_alerts` and `system_controls` (founder emergency
  stop, provider pauses, source disables, replay requests — default-deny
  authorization, audited). The Control Centre data layer exposes Webhook
  Monitor, Agent Queue, Worker Monitor, CI Monitor, Schedule Monitor,
  system health and founder controls views; all report honest
  unavailable states when no data source is wired.
- **Processing**: the existing `worker.cjs` runtime executes due tasks
  against the D1 task-queue adapter. The default executor is the reviewed,
  Workerd-verified deterministic agent-plan executor (bundled registries,
  `modelInvoked:false`, no side effects) — see
  [event-gateway-worker-compatibility.md](event-gateway-worker-compatibility.md).
  Unregistered task kinds still fail closed with `NO_EXECUTOR_CONFIGURED`
  (honest dead-letter). Emergency stop pauses consumption; heartbeats and
  `/healthz` keep reporting during the stop.
- **Scheduled maintenance**: Cloudflare cron → expired-lease recovery, due
  schedule dispatch, due-task processing. No `setInterval` in production.
- **Separation**: the durable-execution Worker (`wrangler.toml`,
  governed consequential execution) is untouched and separate.

Founder-control mutations require an authorizer wired by the owner in code
(`createD1OperationsStore` / `createFounderControls`); the Worker exposes
NO unauthenticated mutation surface. Replay of events is an owner-requested,
audited, observable operation — never automatic.

## Staging state and remaining owner steps

1. **D1 database — provisioned and migrated**
   ```bash
   wrangler d1 create radarmatrix-event-gateway
   ```
   The dedicated database ID is already in `wrangler.event-gateway.toml`.
   Wrangler uses `migrations_pattern = "migrations/000[23]_*.sql"` to exclude
   the unrelated `0001_durable_execution.sql`. Local Wrangler resolution
   listed exactly migrations 0002 and 0003. Both were applied remotely and
   verified from `d1_migrations`; direct Cloudflare SQL inspection confirmed
   the expected tables, indexes and append-only triggers.
   ```bash
   wrangler d1 migrations apply radarmatrix-event-gateway --remote
   ```
2. **Queues — provisioned; binding config prepared**
   ```bash
   wrangler queues create radarmatrix-agent-dispatch
   wrangler queues create radarmatrix-agent-dispatch-dlq
   ```
   The dedicated queue and DLQ exist, and producer/consumer bindings are in
   `wrangler.event-gateway.toml`. The consumer uses batch size 1 and retries 3
   times before Cloudflare's configured DLQ path. End-to-end Cloudflare queue
   delivery and DLQ behavior remain unverified because no Worker is deployed.
3. **Secrets** (set by name only; never commit values):
   ```bash
   wrangler secret put GITHUB_WEBHOOK_SECRET     # GitHub webhook secret
   wrangler secret put GENERIC_WEBHOOK_SECRET    # generic HMAC providers
   wrangler secret put TELEGRAM_WEBHOOK_SECRET   # Telegram bot secret token
   wrangler secret put DISCORD_PUBLIC_KEY        # Discord app public key (Ed25519)
   ```
   A provider without its secret fails closed (`SECRET_NOT_CONFIGURED`).
4. **Executor wiring**: `event-gateway-executors.ts` intentionally remains
   empty. The repository has a deterministic local planner, but its registry
   initialization relies on runtime components not yet verified in the
   Cloudflare Worker bundle. Until that compatibility and its behavior are
   reviewed and tested, `agent.plan` fails closed with
   `NO_EXECUTOR_CONFIGURED` and must not be enabled for consequential work.
5. **Secrets and activation**: secret values have not been set or inspected;
   owner must securely configure required names. Do not enable processing until
   the executor, bindings, security, retries/DLQ and emergency stop gates pass
   and the owner explicitly approves staging activation.
6. **Cron and deploy**: Cron stays disabled. Deployment, public routes and
   workers.dev exposure are not authorized by this change. Get owner approval
   before deployment or route/exposure changes; never deploy to the separate
   durable-execution Worker.
7. **GitHub webhook**: in the repository settings, add a webhook pointing at
   `https://<worker-route>/webhooks/github`, content type
   `application/json`, secret = `GITHUB_WEBHOOK_SECRET`, events: push,
   pull_request, issues, workflow_run, check_run, release, create, delete.
8. **Local development**: `wrangler dev --config wrangler.event-gateway.toml --local`
   with `--var EVENT_GATEWAY_ENABLED:true` and local D1
   (`wrangler d1 migrations apply radarmatrix-event-gateway --local`).
9. **Staging validation**: after separately approved deployment, send a signed
    test delivery; confirm the event row, idempotency key, task row and audit
    chain in D1 before enabling producers.

## Local verification without Cloudflare

`npm test` includes `tests/webhook-d1.test.mjs`, which applies the real
migration to an in-memory SQLite database (via `node:sqlite`), wraps it in a
D1-binding shim, and runs the full pipeline: signed GitHub webhook → 202 →
durable event + task rows → existing worker executes → COMPLETED, plus
replay dedup, retry/dead-letter, lease recovery and approval gating. This
verifies the adapter contract; it does NOT verify Cloudflare D1/Queues
themselves.
