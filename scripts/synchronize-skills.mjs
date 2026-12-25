#!/usr/bin/env node
/**
 * RADARMatrix skill synchronization CLI.
 *
 * Usage:
 *   node scripts/synchronize-skills.mjs --source <upstream-checkout> [--commit <sha>] [--apply]
 *   node scripts/synchronize-skills.mjs --source <upstream-checkout> --provenance-only
 *
 * Without --apply the run is a dry run: it prints the synchronization plan as
 * JSON and changes nothing. With --apply it backs up overwritten files, copies
 * approved new/modified skills, enriches registry.json provenance and rebuilds
 * the skill manifest. Removed-upstream skills are always reported for an owner
 * decision and are never deleted automatically. Local extensions are preserved.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const sync = require('../apps/mcp-server/src/runtime/skill-sync.cjs');

const ROOT = resolve(import.meta.dirname, '..');
const REGISTRY_PATH = sync.REGISTRY_PATH;

function parseArgs(argv) {
  const args = { apply: false, provenanceOnly: false, source: null, commit: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') args.apply = true;
    else if (arg === '--provenance-only') args.provenanceOnly = true;
    else if (arg === '--source') args.source = argv[++i];
    else if (arg === '--commit') args.commit = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.source && !args.provenanceOnly) {
    console.error('Usage: synchronize-skills.mjs --source <upstream-checkout> [--commit <sha>] [--apply]');
    process.exit(2);
  }

  const registry = sync.loadCanonicalRegistry();
  const agentRegistry = sync.loadAgentRegistry();
  const syncedAt = new Date().toISOString();

  if (args.provenanceOnly) {
    // Re-stamp provenance from the registry's own sourcePack without an
    // upstream checkout. Content hashes are taken from the manifest when
    // available so provenance stays truthful.
    const manifest = existsSync(sync.MANIFEST_PATH) ? sync.loadJson(sync.MANIFEST_PATH) : null;
    const manifestById = new Map(((manifest && manifest.skills) || []).map((s) => [s.id, s]));
    const sourceCommit = args.commit || (registry.sourcePack && registry.sourcePack.commit) || null;
    const sourceRepository = (registry.sourcePack && registry.sourcePack.repository) || null;
    const enriched = {
      ...registry,
      sourcePack: { ...(registry.sourcePack || {}), commit: sourceCommit, repository: sourceRepository },
      skills: (registry.skills || []).map((skill) => {
        if (skill.localExtension === true) {
          return { ...skill, validationStatus: 'VALIDATED', syncState: 'ACTIVE', deprecated: false };
        }
        const manifestEntry = manifestById.get(skill.id);
        return {
          ...skill,
          sourceRepository,
          sourceCommit,
          contentHash: manifestEntry ? manifestEntry.sha256 : skill.contentHash || null,
          validationStatus: 'VALIDATED',
          syncState: 'ACTIVE',
          deprecated: false,
          lastSyncedAt: syncedAt,
        };
      }),
    };
    writeFileSync(REGISTRY_PATH, `${JSON.stringify(enriched, null, 2)}\n`);
    console.log(`provenance stamped on ${(registry.skills || []).length} skills @ ${sourceCommit}`);
    return;
  }

  const upstreamSkills = sync.discoverUpstreamSkills(args.source);
  const plan = sync.planSynchronization({
    registry,
    upstreamSkills,
    agentRegistry,
    sourceCommit: args.commit || null,
    registryRoot: sync.AGENT_SKILLS_ROOT,
  });

  if (!args.apply) {
    console.log(JSON.stringify({ dryRun: true, plan }, null, 2));
    return;
  }

  const applyResult = sync.applySynchronization(plan, {
    sourceRoot: args.source,
    registryRoot: sync.AGENT_SKILLS_ROOT,
    write: true,
  });
  if (applyResult.errors.length > 0) {
    console.error(JSON.stringify({ applied: applyResult.applied, errors: applyResult.errors }, null, 2));
    console.error('Synchronization failed; last known-good state retained. Run with --apply after fixing errors.');
    process.exit(1);
  }

  // Register only the skills the plan actually approved for add/modify.
  const approvedIds = new Set([
    ...plan.changes.new.map((c) => c.id),
    ...plan.changes.modified.map((c) => c.id),
  ]);
  const approvedUpstream = upstreamSkills.filter((s) => approvedIds.has(s.id) || (registry.skills || []).some((r) => r.id === s.id));
  const enriched = sync.enrichRegistryWithProvenance(registry, {
    upstreamSkills: approvedUpstream,
    sourceCommit: args.commit || (registry.sourcePack && registry.sourcePack.commit) || null,
    sourceRepository: (registry.sourcePack && registry.sourcePack.repository) || null,
    syncedAt,
  });
  if (enriched.sourcePack) {
    enriched.sourcePack = { ...enriched.sourcePack, commit: args.commit || enriched.sourcePack.commit };
  }
  writeFileSync(REGISTRY_PATH, `${JSON.stringify(enriched, null, 2)}\n`);

  execFileSync(process.execPath, [resolve(ROOT, 'scripts/rebuild-skill-manifest.mjs')], { stdio: 'inherit' });

  console.log(JSON.stringify({
    dryRun: false,
    applied: applyResult.applied,
    backups: applyResult.backups.map((b) => b.backupFile),
    affectedAgentIds: plan.affectedAgentIds,
    staleAgents: plan.staleAgents,
    requiresOwnerDecision: plan.requiresOwnerDecision,
    removedUpstream: plan.changes.removedUpstream,
  }, null, 2));
}

main();
