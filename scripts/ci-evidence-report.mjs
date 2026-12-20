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
  if (header) { current = { name: header[1], passed: 0, failed: 0, skipped: 0, threw: null }; suites.push(current); continue; }
  const result = /(\d+) passed, (\d+) failed/.exec(line);
  if (result && current) { current.passed = Number(result[1]); current.failed = Number(result[2]); }
  const skipped = /(\d+) skipped/.exec(line);
  if (skipped && current) current.skipped = Number(skipped[1]);
  // A suite that throws is reported by the runner as a failure but emits no
  // "N passed, N failed" line. Capture the thrown error so it is never
  // silently rendered as 0/0/0.
  const thrown = /^\s*\u2717 (.+?): (.+)$/.exec(line);
  if (thrown && current) {
    current.failed = Math.max(current.failed, 1);
    current.threw = current.threw || `${thrown[1]}: ${thrown[2]}`;
  }
}

// The runner prints a FAILED SUITES block; use it as the authoritative list of
// failing suites so a thrown suite cannot be missed by the line parser.
const failedBlock = /FAILED SUITES:([\s\S]*?)\u255a/.exec(output);
if (failedBlock) {
  for (const raw of failedBlock[1].split('\n')) {
    const entry = /^\u2551\s+- (.+?)(?: \((.*)\))?$/.exec(raw.trim());
    if (!entry) continue;
    const name = entry[1].trim().replace(/^\u25b6\s*/, '');
    const suite = suites.find((s) => s.name === name || s.name.includes(name) || name.includes(s.name));
    if (suite) {
      if (suite.failed === 0) suite.failed = 1;
      if (!suite.threw && entry[2]) suite.threw = entry[2];
    } else {
      suites.push({ name, passed: 0, failed: 1, skipped: 0, threw: entry[2] || 'reported by runner' });
    }
  }
}

const totalPassed = suites.reduce((s, x) => s + x.passed, 0);
const totalFailed = suites.reduce((s, x) => s + x.failed, 0);
const totalSkipped = suites.reduce((s, x) => s + x.skipped, 0);
const failing = suites.filter((s) => s.failed > 0 || s.threw !== null);

// Deferred work is declared explicitly — never silently omitted.
const deferred = [
  'Phase F: real model-driven execution of workforce agents (provider invocation) — not part of this milestone',
  'Phase G: Cloudflare Cron trigger for the scheduled health check — remains disabled until separate activation approval',
  'Data-metrics tutoring engine: automatic discovery of new sources beyond founder-fed URLs (the fetching step pulls founder-fed URLs; the engine emits next-cycle queries for more sources)',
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
  thrownSuites: suites.filter((s) => s.threw !== null).map((s) => ({ name: s.name, error: s.threw })),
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
    ...(failing.length
      ? ['## Failing suites', '', ...failing.map((s) => `- ${s.name}${s.threw ? ` — ${s.threw}` : ''}`), '']
      : []),
    '',
    '## Deferred (not claimed as passing)',
    '',
    ...deferred.map((d) => `- ${d}`),
    '',
    `Result: ${run.status === 0 && failing.length === 0 ? 'PASS' : 'FAIL'}`,
  ];
  const text = lines.join('\n');
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`, { flag: 'a' });
}

process.exit(run.status === 0 && failing.length === 0 ? 0 : 1);
