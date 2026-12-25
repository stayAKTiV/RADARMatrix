#!/usr/bin/env node
/**
 * RADARMatrix upstream skill freshness check (directive: knowledge continuity).
 *
 * The read-only monitor (scripts/check-skill-freshness.mjs) only compares
 * against a local checkout; without one it reports NOT_CHECKED. This script
 * actually inspects the configured upstream source:
 *
 *   1. Reads the upstream repository + commit from apps/agent-skills/registry.json
 *      (sourcePack.repository / sourcePack.commit).
 *   2. Downloads that exact commit's archive from GitHub (or uses a local
 *      checkout passed with --source).
 *   3. Runs the existing buildFreshnessReport() against the real upstream tree.
 *
 * It performs NO writes to the repository and NO skill activation. Exit code
 * 0 = upstream inspected and everything current; 1 = stale/outdated skills or
 * failures; 2 = usage/network error (upstream could not be inspected).
 *
 * Usage:
 *   node scripts/check-skill-freshness-upstream.mjs [--json] [--source <dir>]
 *   GITHUB_TOKEN=... (optional, raises rate limit)
 */
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const sync = require('../apps/mcp-server/src/runtime/skill-sync.cjs');

function parseArgs(argv) {
  const args = { source: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--json') args.json = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const registry = JSON.parse(readFileSync(new URL('../apps/agent-skills/registry.json', import.meta.url), 'utf8'));
const pack = registry.sourcePack || {};
const repository = pack.repository;
const commit = pack.commit;

let sourceRoot = args.source;
let tempDir = null;
let upstreamMeta = { repository, commit, mode: args.source ? 'local-checkout' : 'github-archive' };

if (!sourceRoot) {
  if (!repository || !commit) {
    console.error('Upstream source is not configured in registry.json sourcePack');
    process.exit(2);
  }
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(repository);
  if (!match) {
    console.error(`Unsupported upstream repository URL: ${repository}`);
    process.exit(2);
  }
  const [, owner, repo] = match;
  tempDir = mkdtempSync(join(tmpdir(), 'radar-upstream-'));
  const archive = join(tempDir, 'upstream.tar.gz');
  const url = `https://api.github.com/repos/${owner}/${repo}/tarball/${commit}`;
  const headers = ['-sSL', '-o', archive, '-H', 'Accept: application/vnd.github+json'];
  if (process.env.GITHUB_TOKEN) headers.push('-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN}`);
  try {
    execFileSync('curl', [...headers, url], { stdio: 'pipe' });
    const extractDir = join(tempDir, 'src');
    execFileSync('mkdir', ['-p', extractDir]);
    execFileSync('tar', ['-xzf', archive, '-C', extractDir, '--strip-components=1']);
    sourceRoot = extractDir;
    if (!existsSync(join(sourceRoot, 'skills'))) {
      console.error(`Upstream archive for ${owner}/${repo}@${commit} has no skills/ directory`);
      process.exit(2);
    }
  } catch (error) {
    console.error(`Failed to fetch upstream ${owner}/${repo}@${commit}: ${error.message}`);
    process.exit(2);
  }
}

const report = sync.buildFreshnessReport({ sourceRoot, sourceCommit: commit });
report.upstreamCheck = upstreamMeta;

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Freshness report generated ${report.generatedAt}`);
  console.log(`Upstream: ${report.upstream.sourceAvailable ? `AVAILABLE (${report.upstream.comparison})` : `NOT AVAILABLE — ${report.upstream.reason}`}`);
  console.log(`Upstream source: ${repository}@${commit} (${upstreamMeta.mode})`);
  console.log(`Skills: ${report.skills.total} total | ${report.skills.current} current | ${report.skills.outdated} outdated | ${report.skills.newDiscovered} new | ${report.skills.deprecated} deprecated | ${report.skills.removedUpstream} removed upstream | ${report.skills.brokenReferences} broken`);
  console.log(`Agents: ${report.agents.total} total | ${report.agents.current} current | ${report.agents.needingUpdate.length} needing update`);
  for (const agent of report.agents.needingUpdate) {
    console.log(`  STALE ${agent.agentId}: ${agent.reasons.map((r) => `${r.skillId} (${r.reason})`).join(', ')}`);
  }
  for (const failure of report.failures) console.log(`  FAILURE ${failure.stage}: ${failure.error}`);
}

if (tempDir) rmSync(tempDir, { recursive: true, force: true });

const stale = report.skills.outdated + report.skills.brokenReferences + report.skills.removedUpstream + report.agents.needingUpdate.length;
process.exit(stale > 0 || report.failures.length > 0 ? 1 : 0);
