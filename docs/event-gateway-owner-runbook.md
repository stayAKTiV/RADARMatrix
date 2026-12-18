# Event Gateway — Owner Runbook

Step-by-step owner checklist to activate the RADARMatrix event gateway in
Cloudflare. Nothing in this runbook has been performed yet: the repository
ships the code, migrations, tests and configuration templates only.

> Safety: perform steps in a staging setup first. Never commit secret
> values. Do not enable processing until executors are wired and reviewed.
> The durable-execution Worker (`wrangler.toml`) is a separate system — do
> not modify it.

## 0. Prerequisites

- [ ] Wrangler CLI installed and authenticated: `npx wrangler@4 login`
- [ ] Owner access to the Cloudflare account that will hold the resources
- [ ] This repository checked out at the PR #40 head

## 1. Create D1 database and apply migrations

```bash
cd apps/mcp-server
npx wrangler@4 d1 create radarmatrix-event-gateway
```

- [ ] Paste the returned `database_id` into `wrangler.event-gateway.toml`
  (`[[d1_databases]]`), replacing the placeholder.
- [ ] Apply migrations (0001, 0002, 0003):
  ```bash
  npx wrangler@4 d1 migrations apply radarmatrix-event-gateway --remote
  ```
- [ ] Verify tables exist: `webhook_events`, `webhook_idempotency_keys`,
  `webhook_audit_events`, `agent_tasks`, `agent_task_events`,
  `webhook_delivery_attempts`, `agent_dead_letters`, `agent_schedules`,
  `agent_heartbeats`, `system_alerts`, `system_controls`.

## 2. Create queues (recommended for production)

```bash
npx wrangler@4 queues create radarmatrix-agent-dispatch
npx wrangler@4 queues create radarmatrix-agent-dispatch-dlq
```

- [ ] Uncomment the `[[queues.producers]]` / `[[queues.consumers]]` blocks
  in `wrangler.event-gateway.toml` with these queue names.
- [ ] Note: the D1 `agent_tasks` table remains the source of truth; queue
  messages are delivery triggers only.

## 3. Set secrets (by name, via CLI — never in files)

```bash
npx wrangler@4 secret put GITHUB_WEBHOOK_SECRET   # GitHub webhook secret
npx wrangler@4 secret put GENERIC_WEBHOOK_SECRET  # generic HMAC providers
npx wrangler@4 secret put TELEGRAM_WEBHOOK_SECRET # Telegram bot secret token
npx wrangler@4 secret put DISCORD_PUBLIC_KEY      # Discord app public key
```

- [ ] Skip any provider you do not use: missing secrets fail closed
  (`SECRET_NOT_CONFIGURED`).

## 4. Wire executors (required before enabling)

- [ ] Edit `src/runtime/webhooks/event-gateway-executors.ts` to register the
  executors you want the consumer to use (example in that file).
- [ ] Review the wiring. Default state = no executor → tasks dead-letter
  honestly with `NO_EXECUTOR_CONFIGURED` (fail-closed).

## 5. Enable and deploy (staging first)

- [ ] Set `EVENT_GATEWAY_ENABLED = "true"` in `wrangler.event-gateway.toml`.
- [ ] Uncomment the `[triggers]` cron block to activate scheduled
  maintenance (lease recovery, due schedules, due tasks).
- [ ] Deploy to staging:
  ```bash
  npx wrangler@4 deploy --config wrangler.event-gateway.toml --env staging
  ```
- [ ] Confirm `GET /healthz` returns `{"ok":true,"eventGateway":"enabled"}`.

## 6. Register the GitHub webhook

- [ ] In the repository settings → Webhooks → Add webhook:
  - Payload URL: `https://<worker-route>/webhooks/github`
  - Content type: `application/json`
  - Secret: the value of `GITHUB_WEBHOOK_SECRET`
  - Events: push, pull_request, pull_request_review, issues, issue_comment,
    workflow_run, check_run, release, create, delete
- [ ] Send a test delivery from GitHub and confirm in D1:
  `webhook_events` row (VERIFIED, ACKNOWLEDGED), `webhook_idempotency_keys`
  row, `agent_tasks` row, `webhook_audit_events` chain intact.

## 7. Staging validation checklist

- [ ] Signed event → 202 → durable event + task rows present.
- [ ] Re-send the same delivery → duplicate acknowledged, no new task.
- [ ] Invalid signature → 401, nothing recorded.
- [ ] Founder emergency stop → tasks stay queued; `/healthz` still 200.
- [ ] Resume → processing continues.
- [ ] Only then enable producers and move to production.

## 8. Operating notes

- [ ] Founder controls (emergency stop, provider pause, replay requests)
  require an authorizer wired in code; the Worker exposes no unauthenticated
  mutation surface.
- [ ] Monitor `agent_heartbeats`, `system_alerts` and the Control Centre
  views for actual operational state.
- [ ] Scheduled GitHub Actions workflows are supplementary diagnostics, not
  the production scheduler.

## Rollback

- [ ] Set `EVENT_GATEWAY_ENABLED = "false"` and redeploy — ingress and
  consumers fail closed immediately.
- [ ] Or use the founder emergency stop (processing paused, monitoring live).
- [ ] D1 data is preserved; nothing is deleted by rollback.
