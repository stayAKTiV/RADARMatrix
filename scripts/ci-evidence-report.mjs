#!/usr/bin/env node
/**
 * RADARMatrix CI evidence report (directive: Phase F/G — readable evidence
 * report identifying passed, failed, skipped and deferred tests).
 *
 * Runs the full test suite, parses the per-suite result lines and writes a
 * Markdown report to stdout (and to $GITHUB_STEP_SUMMARY when set). Exits
 * non-zero when any suite fails. Skipped tests are reported as SKIPPED and
 * are never counted as passing.
 *
 * Usage: node scripts/ci-evidence-report.mjs [--json]
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const json = process.argv.includes('--json');
const run = spawnSync('npm', ['test'], {
  encoding: 'utf8',
  env: { ...process.env, RADARMATRIX_RUNTIME_MODE: 'test' },
  maxBuffer: 64 * 1024 * 1024,
});
const output = `${run.stdout || ''}\n${run.stderr || ''}`;

const suites = [];
let current = null;
for (const line of output.split('\n')) {
  const header = /^\u25b6 (.+)$/.exec(line.trim());
  if (header) { current = { name: header[1], passed: 0, failed: 0, skipped: 0 }; suites.push(current); continue; }
  const result = /(\d+) passed, (\d+) failed/.exec(line);
  if (result && current) { current.passed = Number(result[1]); current.failed = Number(result[2]); }
  const skipped = /(\d+) skipped/.exec(line);
  if (skipped && current) current.skipped = Number(skipped[1]);
}

const totalPassed = suites.reduce((s, x) => s + x.passed, 0);
const totalFailed = suites.reduce((s, x) => s + x.failed, 0);
const totalSkipped = suites.reduce((s, x) => s + x.skipped, 0);
const failing = suites.filter((s) => s.failed > 0);

// Deferred work is declared explicitly — never silently omitted.
const deferred = [
  'Phase F: real model-driven execution of workforce agents (provider invocation) — not part of this milestone',
  'Phase G: Cloudflare Cron trigger for the scheduled health check — remains disabled until separate activation approval',
  'Data-metrics tutoring engine: live web fetching of founder-fed URLs and automatic ingestion of new sources — the daily loop runs on supplied sources and emits next-cycle queries; fetching is a separate authorized step',
  'Staging deployment of this branch — requires separate authorization',
];

const report = {
  generatedAt: new Date().toISOString(),
  commit: process.env.GITHUB_SHA || null,
  runId: process.env.GITHUB_RUN_ID || null,
  suites: suites.length,
  passed: totalPassed,
  failed: totalFailed,
  skipped: totalSkipped,
  failingSuites: failing.map((s) => s.name),
  deferred,
  exitCode: run.status,
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const lines = [
    '# RADARMatrix CI evidence report',
    '',
    `- Commit SHA: ${report.commit || 'local'}`,
    `- Workflow run ID: ${report.runId || 'local'}`,
    `- Suites: ${report.suites}`,
    `- Tests passed: ${report.passed}`,
    `- Tests failed: ${report.failed}`,
    `- Tests skipped: ${report.skipped}`,
    '',
    '## Per-suite results',
    '',
    '| Suite | Passed | Failed | Skipped |',
    '|---|---|---|---|',
    ...suites.map((s) => `| ${s.name} | ${s.passed} | ${s.failed} | ${s.skipped} |`),
    '',
    '## Deferred (not claimed as passing)',
    '',
    ...deferred.map((d) => `- ${d}`),
    '',
    `Result: ${run.status === 0 ? 'PASS' : 'FAIL'}`,
  ];
  const text = lines.join('\n');
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`, { flag: 'a' });
}

process.exit(run.status === 0 ? 0 : 1);
