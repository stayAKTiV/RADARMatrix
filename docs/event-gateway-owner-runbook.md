# Event Gateway — Owner Runbook

Staging preparation for PR #40 is underway. Dedicated Cloudflare staging resources are provisioned and the remote D1 schema is applied. The Worker is **not deployed**, event processing remains **disabled**, Cron remains **disabled**, no provider secrets have been set or inspected, and no GitHub webhook has been registered. Do not merge this PR as part of these steps.

> Keep the Event Gateway separate from the existing durable-execution staging Worker, D1 and R2. Never put secret values in source, config, docs, logs, PR comments or ordinary chat. Do not enable processing, Cron, deployment, routes/exposure, credentials or live webhooks without the exact owner approval required for that action. `workers_dev` remains off.

## Verified staging resources

- Event Gateway Worker name: `radarmatrix-event-gateway` (not deployed).
- Dedicated Event Gateway D1: `radarmatrix-event-gateway`, ID `25764bec-1bb3-48ec-bd94-de8a61e10133`.
- Dispatch queue: `radarmatrix-agent-dispatch`.
- Dead-letter queue: `radarmatrix-agent-dispatch-dlq`.
- Unrelated durable-execution resources left untouched: Worker `radarmatrix-durable-execution-staging`, D1 `radarmatrix-staging`, R2 `radarmatrix-artifacts-staging`.

The D1 migration ledger and schema were directly inspected through Cloudflare. Only `0002_event_gateway.sql` and `0003_agent_operations.sql` are recorded; `0001_durable_execution.sql` is intentionally excluded. Wrangler config uses `migrations_pattern = "migrations/000[23]_*.sql"`, and local Wrangler resolution confirmed those exact two migration files.

## Code and test status

The Worker config has the dedicated D1 and queue bindings, consumer batch size 1, zero-second timeout, three retries and the named DLQ. It has `EVENT_GATEWAY_ENABLED = "false"`, `workers_dev = false`, and no active Cron trigger. Ingress sends a `{taskId,eventId}` queue trigger after durable task creation; failed sends return a retryable 503, and provider redelivery re-signals the same D1 task. Queue messages are triggers, not task-state authority. Emergency-stop queue messages are retried with a 60-second delay rather than acknowledged as processed.

The executor registry remains empty. Although the repository has a deterministic planner, its adapter/registry runtime compatibility with a Cloudflare Worker bundle has not been established. Tasks therefore fail closed with `NO_EXECUTOR_CONFIGURED`; do not enable processing until a bounded executor is reviewed and tested in the actual Worker runtime. Local targeted webhook, operations and event-acceptance tests pass; cloud queue delivery, DLQ behavior and Worker binding deployment are not yet verified.

## Owner actions — only after separate approvals

1. **Review executor and security gates.** Verify a bounded executor in the Cloudflare bundle/runtime, missing-secret fail-closed behavior, webhook signatures, idempotency, bounded retry/DLQ, emergency stop, and queue recovery. The runtime must not imply consequential execution when it only creates a deterministic plan.
2. **Secrets.** If and when approved, set only the required names through the secure Cloudflare secret interface: `GITHUB_WEBHOOK_SECRET`, `GENERIC_WEBHOOK_SECRET`, `TELEGRAM_WEBHOOK_SECRET`, `DISCORD_PUBLIC_KEY`. Never disclose or copy secret values. Verify presence by name/binding status only. An unset provider secret must continue to fail closed with `SECRET_NOT_CONFIGURED`.
3. **Activation gate.** Do not set `EVENT_GATEWAY_ENABLED=true` until remote migrations, queue/DLQ behavior, secret names, executor wiring, Worker bindings, security tests, retries and emergency-stop controls have passed review and the owner explicitly approves staging activation.
4. **Cron and deployment.** Cron is intentionally commented out. Activate it only after maintenance behavior and staging config are reviewed and approved. Deploy only to the dedicated staging Worker after explicit approval. No workers.dev, custom route or other public exposure is approved by this work; obtain explicit approval before changing exposure. Never deploy over the durable-execution Worker.
5. **GitHub webhook.** No webhook registration is claimed. Only after an approved route is deployed and verified, register through the connected GitHub integration if permissions allow. Otherwise an owner may manually configure the actual verified route at `/webhooks/github`, content type `application/json`, secret selected from the securely configured name, and events `push`, `pull_request`, `issues`, `workflow_run`, `check_run`, `release`, `create`, `delete`. Do not invent a URL or claim registration without evidence.
6. **Live staging acceptance.** After the preceding approvals and deployment, verify a signed event creates one durable event/task and an intact audit chain; replay creates no duplicate; invalid signatures record no event; queue delivery processes a durable task; bounded failures reach the configured DLQ; emergency stop defers consumption; and recovery preserves task history. Capture direct Cloudflare evidence before describing any item as verified.

## Rollback

If staging activation is separately approved and later needs to be stopped, set `EVENT_GATEWAY_ENABLED=false` and redeploy the dedicated staging Worker. The founder emergency stop is another processing pause; read-only health and monitoring can remain available. Do not delete D1 data or change public exposure as an improvised rollback.