#!/usr/bin/env node
/**
 * RADARMatrix Agent Loop worker entry point (RADARMatrix 2, Phase 3)
 *
 * Runs the scheduler and worker independently of the admin portal and browser
 * interface. This demonstrates scheduled execution: the process claims due
 * tasks, executes them and records outcomes while no user interface is open.
 *
 * Usage:
 *   node scripts/run-agent-loop.mjs --queue <tasks.json> [--once]
 *                                   [--interval <ms>] [--worker-id <id>]
 *
 *   --once       Run one scheduler+worker cycle and exit (default).
 *   --interval   Re-run every <ms> milliseconds until interrupted (scheduled
 *                execution without the admin portal open).
 *
 * The queue file must already exist or be created by the queue. Tasks are
 * normally submitted through the agent-loop engine (submitTask).
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTaskQueue } = require('../apps/mcp-server/src/runtime/task-queue.cjs');
const scheduler = require('../apps/mcp-server/src/runtime/scheduler.cjs');
const { createWorker } = require('../apps/mcp-server/src/runtime/worker.cjs');

function parseArgs(argv) {
  const args = { queue: null, once: true, interval: null, workerId: `worker_${process.pid}` };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--queue') args.queue = argv[++i];
    else if (arg === '--once') args.once = true;
    else if (arg === '--interval') { args.interval = Number(argv[++i]); args.once = false; }
    else if (arg === '--worker-id') args.workerId = argv[++i];
  }
  return args;
}

async function runCycle(queue, worker) {
  const tick = scheduler.tick(queue);
  const result = await worker.runUntilIdle();
  return { tick: { dueTaskIds: tick.dueTaskIds, recoveredLeaseTaskIds: tick.recoveredLeaseTaskIds }, result, summary: queue.summary() };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.queue) {
    console.error('Usage: run-agent-loop.mjs --queue <tasks.json> [--once | --interval <ms>] [--worker-id <id>]');
    process.exit(2);
  }
  const queue = createTaskQueue({ filePath: args.queue });
  const worker = createWorker({ queue, workerId: args.workerId });

  if (args.once || !args.interval) {
    const report = await runCycle(queue, worker);
    console.log(JSON.stringify({ mode: 'once', workerId: args.workerId, ...report }, null, 2));
    return;
  }

  // Scheduled mode: tick repeatedly without any user interface open.
  console.log(JSON.stringify({ mode: 'scheduled', workerId: args.workerId, intervalMs: args.interval, queue: args.queue }));
  const timer = setInterval(async () => {
    try {
      const report = await runCycle(queue, worker);
      if (report.result.cycles > 0 || report.tick.recoveredLeaseTaskIds.length > 0) {
        console.log(JSON.stringify({ at: new Date().toISOString(), ...report }));
      }
    } catch (error) {
      console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message }));
    }
  }, args.interval);
  const shutdown = () => { clearInterval(timer); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
