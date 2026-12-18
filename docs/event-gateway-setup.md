# Event Gateway — Owner Setup & Provisioning

Status of this subsystem (honest separation):

| State | Value |
| --- | --- |
| Implemented locally | Yes — gateway, D1 adapters, Worker entry, migrations |
| Tested locally | Yes — Node test suite incl. SQLite-backed D1 shim |
| Typechecked | Yes — `npm run typecheck` |
| CI verified | Pending — CI workflows are a separate milestone |
| Cloudflare configured | **No** — no D1/Queue/Worker resources exist yet |
| Cloudflare deployed | **No** |
| Live webhook verified | **No** |
| 24/7 processing verified | **No** |

## Architecture recap

- **Ingress**: `POST /webhooks/:provider` on the event-gateway Worker
  (`wrangler.event-gateway.toml`). Provider verification follows official
  schemes only (GitHub HMAC-SHA256, generic HMAC + timestamp window,
  Telegram secret token, Discord Ed25519 interactions).
- **Durable ledger**: D1 tables from `migrations/0002_event_gateway.sql`
  (`webhook_events`, `webhook_idempotency_keys`, `webhook_audit_events`,
  `agent_tasks`, `agent_task_events`, `webhook_delivery_attempts`,
  `agent_dead_letters`, `agent_schedules`). D1 is the source of truth;
  queue messages are delivery triggers only.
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
  against the D1 task-queue adapter. Executors are wired in
  `src/runtime/webhooks/event-gateway-executors.ts` — **none are wired by
  default**; unwired tasks dead-letter honestly with
  `NO_EXECUTOR_CONFIGURED` instead of running an unreviewed path.
  Emergency stop pauses consumption; heartbeats and `/healthz` keep
  reporting during the stop.
- **Scheduled maintenance**: Cloudflare cron → expired-lease recovery, due
  schedule dispatch, due-task processing. No `setInterval` in production.
- **Separation**: the durable-execution Worker (`wrangler.toml`,
  governed consequential execution) is untouched and separate.

Founder-control mutations require an authorizer wired by the owner in code
(`createD1OperationsStore` / `createFounderControls`); the Worker exposes
NO unauthenticated mutation surface. Replay of events is an owner-requested,
audited, observable operation — never automatic.

## Owner provisioning steps (not performed by this repository change)

1. **D1 database**
   ```bash
   wrangler d1 create radarmatrix-event-gateway
   ```
   Put the returned `database_id` in `wrangler.event-gateway.toml`
   (`[[d1_databases]]`), then apply migrations:
   ```bash
   wrangler d1 migrations apply radarmatrix-event-gateway --remote
   ```
2. **Queues (optional but recommended for production)**
   ```bash
   wrangler queues create radarmatrix-agent-dispatch
   wrangler queues create radarmatrix-agent-dispatch-dlq
   ```
   Uncomment the `[[queues.producers]]` / `[[queues.consumers]]` blocks in
   `wrangler.event-gateway.toml` with these names.
3. **Secrets** (set by name only; never commit values):
   ```bash
   wrangler secret put GITHUB_WEBHOOK_SECRET     # GitHub webhook secret
   wrangler secret put GENERIC_WEBHOOK_SECRET    # generic HMAC providers
   wrangler secret put TELEGRAM_WEBHOOK_SECRET   # Telegram bot secret token
   wrangler secret put DISCORD_PUBLIC_KEY        # Discord app public key (Ed25519)
   ```
   A provider without its secret fails closed (`SECRET_NOT_CONFIGURED`).
4. **Executor wiring**: edit `src/runtime/webhooks/event-gateway-executors.ts`
   to register the executors you want the consumer to use (for example the
   agent-plan executor backed by a bundled agent registry). Review before
   enabling.
5. **Enable**: set `EVENT_GATEWAY_ENABLED = "true"` in
   `wrangler.event-gateway.toml` only after steps 1–4 are done and reviewed.
6. **Cron trigger**: uncomment `[triggers]` in `wrangler.event-gateway.toml`
   to activate scheduled maintenance.
7. **Deploy**: `wrangler deploy --config wrangler.event-gateway.toml`
   (owner action; not performed here). The Worker is NOT on `workers.dev`;
   bind a custom route or use queue + scheduled triggers only.
8. **GitHub webhook**: in the repository settings, add a webhook pointing at
   `https://<worker-route>/webhooks/github`, content type
   `application/json`, secret = `GITHUB_WEBHOOK_SECRET`, events: push,
   pull_request, issues, workflow_run, check_run, release, create, delete.
9. **Local development**: `wrangler dev --config wrangler.event-gateway.toml --local`
   with `--var EVENT_GATEWAY_ENABLED:true` and local D1
   (`wrangler d1 migrations apply radarmatrix-event-gateway --local`).
10. **Staging validation**: deploy to a staging Worker first; send a signed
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
