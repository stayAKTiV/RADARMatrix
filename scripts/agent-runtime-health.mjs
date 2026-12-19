#!/usr/bin/env node
/**
 * Agent runtime health report (read-only).
 *
 * Reports ACTUAL state from the configured local stores — never assumes a
 * process is healthy because it is alive. With no store paths configured it
 * reports NOT_CONFIGURED honestly.
 *
 * Usage:
 *   node scripts/agent-runtime-health.mjs [--queue <tasks.json>] [--inbox <inbox.json>]
 *                                         [--idempotency <idempotency.json>] [--json]
 *
 * Exit code 0 always (this is a report, not a gate); consumers decide.
 * No writes, no network I/O.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createWebhookInbox } = require('../apps/mcp-server/src/runtime/webhooks/webhook-inbox.cjs');
const { createIdempotencyStore } = require('../apps/mcp-server/src/runtime/webhooks/webhook-idempotency.cjs');

function parseArgs(argv) {
  const args = { queue: null, inbox: null, idempotency: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--queue') args.queue = argv[++i];
    else if (arg === '--inbox') args.inbox = argv[++i];
    else if (arg === '--idempotency') args.idempotency = argv[++i];
    else if (arg === '--json') args.json = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const report = { generatedAt: new Date().toISOString(), tasks: 'NOT_CONFIGURED', inbox: 'NOT_CONFIGURED', idempotency: 'NOT_CONFIGURED' };

try {
  if (args.queue) report.tasks = createTaskQueue({ filePath: args.queue }).summary();
  if (args.inbox) report.inbox = createWebhookInbox({ filePath: args.inbox }).summary();
  if (args.idempotency) report.idempotency = createIdempotencyStore({ filePath: args.idempotency }).summary();
} catch (error) {
  report.error = error.message;
}

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Agent runtime health report ${report.generatedAt}`);
  console.log(`Tasks:     ${typeof report.tasks === 'string' ? report.tasks : JSON.stringify(report.tasks)}`);
  console.log(`Inbox:     ${typeof report.inbox === 'string' ? report.inbox : JSON.stringify(report.inbox)}`);
  console.log(`Idempotency: ${typeof report.idempotency === 'string' ? report.idempotency : JSON.stringify(report.idempotency)}`);
  if (report.error) console.log(`Error: ${report.error}`);
}
