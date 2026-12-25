#!/usr/bin/env node
/**
 * Agent runtime recovery operations (LOCAL file-backed stores only).
 *
 * Safe, allowlisted recovery actions for local development and CI
 * diagnostics. There is NO production target, no network access, no shell
 * execution and no arbitrary command input — the operation name is
 * validated against a strict allowlist.
 *
 * Usage:
 *   node scripts/agent-recovery.mjs --operation <name> [--queue <tasks.json>] [--inbox <inbox.json>]
 *
 * Operations:
 *   recover-leases  Recover expired worker leases on the local task queue.
 *   list-review     List webhook events waiting in the REVIEW queue.
 *   dead-letters    List dead-lettered tasks on the local task queue.
 *
 * Exit code 0 on success, 1 on failure, 2 on usage/validation errors.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const { createWebhookInbox } = require('../apps/mcp-server/src/runtime/webhooks/webhook-inbox.cjs');

const OPERATIONS = new Set(['recover-leases', 'list-review', 'dead-letters']);

function parseArgs(argv) {
  const args = { operation: null, queue: null, inbox: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--operation') args.operation = argv[++i];
    else if (arg === '--queue') args.queue = argv[++i];
    else if (arg === '--inbox') args.inbox = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.operation || !OPERATIONS.has(args.operation)) {
  console.error(`Usage: node scripts/agent-recovery.mjs --operation <${[...OPERATIONS].join('|')}> [--queue <tasks.json>] [--inbox <inbox.json>]`);
  process.exit(2);
}

try {
  if (args.operation === 'recover-leases') {
    if (!args.queue) throw new Error('--queue is required for recover-leases');
    const recovered = createTaskQueue({ filePath: args.queue }).recoverExpiredLeases();
    console.log(`Recovered ${recovered.length} expired lease(s): ${recovered.join(', ') || 'none'}`);
  } else if (args.operation === 'list-review') {
    if (!args.inbox) throw new Error('--inbox is required for list-review');
    const review = createWebhookInbox({ filePath: args.inbox }).reviewQueue();
    console.log(`REVIEW queue: ${review.length} event(s)`);
    for (const event of review) console.log(`  - ${event.eventId} (${event.eventType}) ${event.statusHistory?.at(-1)?.note || ''}`);
  } else if (args.operation === 'dead-letters') {
    if (!args.queue) throw new Error('--queue is required for dead-letters');
    const dead = createTaskQueue({ filePath: args.queue }).deadLetters();
    console.log(`Dead letters: ${dead.length} task(s)`);
    for (const task of dead) console.log(`  - ${task.id} [${task.lastError?.class || 'unknown'}] ${task.lastError?.message || ''}`);
  }
} catch (error) {
  console.error(`Recovery operation failed: ${error.message}`);
  process.exit(1);
}
