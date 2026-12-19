/**
 * Skill & Knowledge Synchronization Engine Tests
 *
 * Covers the continuous synchronization requirement:
 *   - upstream skill discovery and content-hash verification
 *   - new / modified / removed-upstream skill detection
 *   - local extension preservation (never overwritten, never deleted)
 *   - agent-to-skill and agent-to-knowledge mapping
 *   - stale agent detection, including a deliberate source skill change
 *   - broken reference detection
 *   - apply with backup, rollback to last known-good state
 *   - idempotent repeated synchronization
 *   - freshness report for the admin dashboard
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const sync = require('../apps/mcp-server/src/runtime/skill-sync.cjs');

const SKILL_A = `---\nname: Skill A\ndescription: First test skill\n---\n\n# Skill A\n\nOriginal content.\n`;
const SKILL_A_V2 = `---\nname: Skill A\ndescription: First test skill\n---\n\n# Skill A\n\nModified upstream content.\n`;
const SKILL_B = `---\nname: Skill B\ndescription: Second test skill\n---\n\n# Skill B\n\nNew upstream skill.\n`;
const LOCAL_EXT = `---\nname: Local Extension\ndescription: Matrix-specific\n---\n\n# Local Extension\n\nMatrix-only content.\n`;

function makeSkill(root, id, content) {
  const dir = join(root, 'skills', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), content);
}

function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), 'skill-sync-'));
  const upstream = join(base, 'upstream');
  const registryRoot = join(base, 'registry');
  mkdirSync(upstream, { recursive: true });
  mkdirSync(registryRoot, { recursive: true });

  // Upstream: skill-a (v1) and skill-b
  makeSkill(upstream, 'skill-a', SKILL_A);
  makeSkill(upstream, 'skill-b', SKILL_B);

  // Local registry root: skill-a (v1, in sync) and local-ext (Matrix extension)
  makeSkill(registryRoot, 'skill-a', SKILL_A);
  makeSkill(registryRoot, 'local-ext', LOCAL_EXT);

  const registry = {
    schemaVersion: 1,
    sourcePack: { repository: 'https://example.com/upstream.git', commit: 'abc123' },
    skills: [
      { id: 'skill-a', name: 'Skill A', sourcePath: 'skills/skill-a/SKILL.md', file: 'skills/skill-a/SKILL.md' },
      { id: 'local-ext', name: 'Local Extension', sourcePath: 'skills/local-ext/SKILL.md', file: 'skills/local-ext/SKILL.md', localExtension: true },
    ],
  };
  const agentRegistry = {
    agents: [
      { id: 'agent-one', skills: ['skill-a'] },
      { id: 'agent-two', skills: ['skill-a', 'local-ext'] },
      { id: 'agent-broken', skills: ['skill-a', 'no-such-skill'] },
    ],
  };
  return { base, upstream, registryRoot, registry, agentRegistry };
}

export async function runAllTests() {
  let failed = 0;
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  };

  // --- upstream discovery -------------------------------------------------
  {
    const f = makeFixture();
    const discovered = sync.discoverUpstreamSkills(f.upstream);
    check('discovery finds every upstream SKILL.md', () => {
      assert.deepEqual(discovered.map((s) => s.id), ['skill-a', 'skill-b']);
    });
    check('discovery reads frontmatter name and description', () => {
      const a = discovered.find((s) => s.id === 'skill-a');
      assert.equal(a.name, 'Skill A');
      assert.equal(a.description, 'First test skill');
    });
    check('discovery computes sha256 content hashes', () => {
      const a = discovered.find((s) => s.id === 'skill-a');
      assert.equal(a.sha256, sync.sha256(SKILL_A));
      assert.equal(a.bytes, Buffer.byteLength(SKILL_A, 'utf8'));
    });
    check('discovery rejects a missing source root', () => {
      assert.throws(() => sync.discoverUpstreamSkills(''), (e) => e.code === 'INVALID_SOURCE_ROOT');
      assert.throws(() => sync.discoverUpstreamSkills(join(f.base, 'nope')), (e) => e.code === 'SOURCE_NOT_FOUND');
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- classification: unchanged / new / local extension ------------------
  {
    const f = makeFixture();
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const classification = sync.classifySkills({
      registrySkills: f.registry.skills,
      upstreamSkills: upstream,
      registryRoot: f.registryRoot,
    });
    check('in-sync skill is unchanged', () => {
      assert.deepEqual(classification.unchanged, ['skill-a']);
    });
    check('upstream-only skill is new_upstream', () => {
      assert.deepEqual(classification.new_upstream.map((s) => s.id), ['skill-b']);
    });
    check('local extension is preserved and never compared', () => {
      assert.deepEqual(classification.local_extensions, ['local-ext']);
      assert.ok(!classification.modified.some((m) => m.id === 'local-ext'));
      assert.ok(!classification.removed_upstream.includes('local-ext'));
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- modified skill detection -------------------------------------------
  {
    const f = makeFixture();
    makeSkill(f.upstream, 'skill-a', SKILL_A_V2); // deliberately change the source
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const classification = sync.classifySkills({
      registrySkills: f.registry.skills,
      upstreamSkills: upstream,
      registryRoot: f.registryRoot,
    });
    check('changed upstream content is detected as modified with both hashes', () => {
      assert.equal(classification.modified.length, 1);
      const m = classification.modified[0];
      assert.equal(m.id, 'skill-a');
      assert.equal(m.localSha256, sync.sha256(SKILL_A));
      assert.equal(m.upstreamSha256, sync.sha256(SKILL_A_V2));
    });
    check('deliberate source change identifies the correct dependent agents', () => {
      const stale = sync.detectStaleAgents({
        agents: f.agentRegistry.agents,
        classification,
        registrySkills: f.registry.skills,
      });
      const staleIds = stale.map((s) => s.agentId).sort();
      assert.deepEqual(staleIds, ['agent-broken', 'agent-one', 'agent-two']);
      const one = stale.find((s) => s.agentId === 'agent-one');
      assert.deepEqual(one.reasons, [{ skillId: 'skill-a', reason: 'SKILL_MODIFIED_UPSTREAM' }]);
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- removed upstream skill ---------------------------------------------
  {
    const f = makeFixture();
    rmSync(join(f.upstream, 'skills', 'skill-a'), { recursive: true, force: true });
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const classification = sync.classifySkills({
      registrySkills: f.registry.skills,
      upstreamSkills: upstream,
      registryRoot: f.registryRoot,
    });
    check('skill absent upstream is reported removed_upstream, not silently deleted', () => {
      assert.deepEqual(classification.removed_upstream, ['skill-a']);
      assert.ok(existsSync(join(f.registryRoot, 'skills', 'skill-a', 'SKILL.md')), 'local file must remain');
    });
    check('agents depending on a removed-upstream skill are stale', () => {
      const stale = sync.detectStaleAgents({
        agents: f.agentRegistry.agents,
        classification,
        registrySkills: f.registry.skills,
      });
      const one = stale.find((s) => s.agentId === 'agent-one');
      assert.deepEqual(one.reasons, [{ skillId: 'skill-a', reason: 'SKILL_REMOVED_UPSTREAM' }]);
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- broken reference detection -----------------------------------------
  {
    const f = makeFixture();
    rmSync(join(f.registryRoot, 'skills', 'skill-a'), { recursive: true, force: true });
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const classification = sync.classifySkills({
      registrySkills: f.registry.skills,
      upstreamSkills: upstream,
      registryRoot: f.registryRoot,
    });
    check('registered file missing on disk is a broken reference', () => {
      assert.deepEqual(classification.broken_references, ['skill-a']);
    });
    check('unknown agent skill reference is detected', () => {
      const stale = sync.detectStaleAgents({
        agents: f.agentRegistry.agents,
        classification,
        registrySkills: f.registry.skills,
      });
      const broken = stale.find((s) => s.agentId === 'agent-broken');
      assert.ok(broken.reasons.some((r) => r.skillId === 'no-such-skill' && r.reason === 'UNKNOWN_SKILL_REFERENCE'));
      assert.ok(broken.reasons.some((r) => r.skillId === 'skill-a' && r.reason === 'SKILL_FILE_MISSING'));
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- planning ------------------------------------------------------------
  {
    const f = makeFixture();
    makeSkill(f.upstream, 'skill-a', SKILL_A_V2);
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const plan = sync.planSynchronization({
      registry: f.registry,
      upstreamSkills: upstream,
      agentRegistry: f.agentRegistry,
      sourceCommit: 'def456',
      registryRoot: f.registryRoot,
      now: () => '2026-12-18T00:00:00.000Z',
    });
    check('plan records source commit and timestamp', () => {
      assert.equal(plan.sourceCommit, 'def456');
      assert.equal(plan.plannedAt, '2026-12-18T00:00:00.000Z');
    });
    check('plan carries modified and new changes with lifecycle transitions', () => {
      assert.deepEqual(plan.changes.modified.map((c) => c.id), ['skill-a']);
      assert.deepEqual(plan.changes.new.map((c) => c.id), ['skill-b']);
      assert.ok(plan.changes.modified[0].lifecycle.includes('CHANGE_DETECTED'));
      assert.ok(plan.changes.new[0].lifecycle.includes('SOURCE_DISCOVERED'));
      assert.ok(plan.changes.new[0].lifecycle.includes('ACTIVE'));
    });
    check('plan identifies all affected agents', () => {
      assert.deepEqual(plan.affectedAgentIds, ['agent-broken', 'agent-one', 'agent-two']);
    });
    check('lifecycle vocabulary is the controlled ordered list', () => {
      assert.deepEqual(sync.SYNC_LIFECYCLE, [
        'SOURCE_DISCOVERED', 'SOURCE_REVIEWED', 'CHANGE_DETECTED', 'CONTENT_VALIDATED',
        'SKILL_OR_KNOWLEDGE_SYNCED', 'MANIFEST_REBUILT', 'AGENT_DEPENDENCIES_UPDATED',
        'RETRIEVAL_VERIFIED', 'ACTIVE', 'DEPRECATED',
      ]);
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- apply, idempotency, rollback ---------------------------------------
  {
    const f = makeFixture();
    makeSkill(f.upstream, 'skill-a', SKILL_A_V2);
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const plan = sync.planSynchronization({
      registry: f.registry,
      upstreamSkills: upstream,
      agentRegistry: f.agentRegistry,
      registryRoot: f.registryRoot,
    });

    const dryRun = sync.applySynchronization(plan, { sourceRoot: f.upstream, registryRoot: f.registryRoot, write: false });
    check('dry run changes nothing', () => {
      assert.equal(dryRun.dryRun, true);
      assert.equal(readFileSync(join(f.registryRoot, 'skills', 'skill-a', 'SKILL.md'), 'utf8'), SKILL_A);
      assert.ok(!existsSync(join(f.registryRoot, 'skills', 'skill-b')));
    });

    const applied = sync.applySynchronization(plan, { sourceRoot: f.upstream, registryRoot: f.registryRoot, write: true });
    check('apply copies new and modified skills and backs up overwritten files', () => {
      assert.deepEqual(applied.applied.map((a) => a.id).sort(), ['skill-a', 'skill-b']);
      assert.equal(readFileSync(join(f.registryRoot, 'skills', 'skill-a', 'SKILL.md'), 'utf8'), SKILL_A_V2);
      assert.equal(readFileSync(join(f.registryRoot, 'skills', 'skill-b', 'SKILL.md'), 'utf8'), SKILL_B);
      assert.equal(applied.backups.length, 1, 'only skill-a was overwritten');
      assert.equal(readFileSync(applied.backups[0].backupFile, 'utf8'), SKILL_A, 'backup holds last known-good content');
    });
    check('apply never touches local extensions', () => {
      assert.equal(readFileSync(join(f.registryRoot, 'skills', 'local-ext', 'SKILL.md'), 'utf8'), LOCAL_EXT);
    });

    // Idempotency: re-classify after apply — everything upstream-sourced is unchanged.
    const upstreamAfter = sync.discoverUpstreamSkills(f.upstream);
    const registryAfter = {
      ...f.registry,
      skills: [
        ...f.registry.skills,
        { id: 'skill-b', name: 'Skill B', sourcePath: 'skills/skill-b/SKILL.md', file: 'skills/skill-b/SKILL.md' },
      ],
    };
    const reclassified = sync.classifySkills({
      registrySkills: registryAfter.skills,
      upstreamSkills: upstreamAfter,
      registryRoot: f.registryRoot,
    });
    check('repeated synchronization is idempotent (no further changes)', () => {
      assert.deepEqual(reclassified.modified, []);
      assert.deepEqual(reclassified.new_upstream, []);
      assert.deepEqual(reclassified.unchanged.sort(), ['skill-a', 'skill-b']);
      assert.deepEqual(reclassified.local_extensions, ['local-ext']);
    });

    // Rollback restores the last known-good content.
    const rollback = sync.rollbackSynchronization({ backupDir: applied.backupDir, registryRoot: f.registryRoot });
    check('rollback restores last known-good state', () => {
      assert.deepEqual(rollback.restored, ['skill-a']);
      assert.equal(readFileSync(join(f.registryRoot, 'skills', 'skill-a', 'SKILL.md'), 'utf8'), SKILL_A);
    });
    check('rollback rejects a missing backup directory', () => {
      assert.throws(() => sync.rollbackSynchronization({ backupDir: join(f.base, 'no-backup') }), (e) => e.code === 'NO_BACKUP');
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- provenance enrichment ----------------------------------------------
  {
    const f = makeFixture();
    const upstream = sync.discoverUpstreamSkills(f.upstream);
    const enriched = sync.enrichRegistryWithProvenance(f.registry, {
      upstreamSkills: upstream,
      sourceCommit: 'def456',
      sourceRepository: 'https://example.com/upstream.git',
      syncedAt: '2026-12-18T00:00:00.000Z',
    });
    check('upstream skills gain full provenance', () => {
      const a = enriched.skills.find((s) => s.id === 'skill-a');
      assert.equal(a.sourceRepository, 'https://example.com/upstream.git');
      assert.equal(a.sourceCommit, 'def456');
      assert.equal(a.contentHash, sync.sha256(SKILL_A));
      assert.equal(a.validationStatus, 'VALIDATED');
      assert.equal(a.syncState, 'ACTIVE');
      assert.equal(a.deprecated, false);
      assert.equal(a.lastSyncedAt, '2026-12-18T00:00:00.000Z');
    });
    check('new upstream skills are registered with provenance', () => {
      const b = enriched.skills.find((s) => s.id === 'skill-b');
      assert.ok(b, 'skill-b must be registered');
      assert.equal(b.file, 'skills/skill-b/SKILL.md');
      assert.equal(b.contentHash, sync.sha256(SKILL_B));
      assert.equal(b.localExtension, false);
    });
    check('local extensions keep their identity and gain no upstream commit', () => {
      const le = enriched.skills.find((s) => s.id === 'local-ext');
      assert.equal(le.localExtension, true);
      assert.equal(le.sourceCommit, undefined);
    });
    check('enrichment does not mutate the input registry', () => {
      assert.equal(f.registry.skills.length, 2);
      assert.equal(f.registry.skills[0].contentHash, undefined);
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- agent knowledge profile --------------------------------------------
  {
    const f = makeFixture();
    const manifest = {
      skills: [
        { id: 'skill-a', sha256: sync.sha256(SKILL_A), bytes: 100 },
      ],
    };
    const knowledgeIndex = {
      cues: [
        { id: 'skill-skill-a', type: 'repo-skill', file: 'skills/skill-a/SKILL.md', version: '1.0.0' },
        { id: 'doc-routing', type: 'repo-doc', file: 'docs/routing.md' },
        { id: 'voice-tone', type: 'workspace-asset', assetId: 'asset_voice' },
      ],
    };
    const skillRegistry = {
      skills: [
        { id: 'skill-a', file: 'skills/skill-a/SKILL.md', contentHash: sync.sha256(SKILL_A), sourceCommit: 'abc123', syncState: 'ACTIVE' },
        { id: 'local-ext', file: 'skills/local-ext/SKILL.md', localExtension: true },
      ],
    };
    const profile = sync.buildAgentKnowledgeProfile(
      { id: 'agent-two', skills: ['skill-a', 'local-ext'] },
      { skillRegistry, knowledgeIndex, manifest },
    );
    check('knowledge profile resolves skills with hash and provenance', () => {
      const a = profile.skills.find((s) => s.id === 'skill-a');
      assert.equal(a.resolved, true);
      assert.equal(a.contentHash, sync.sha256(SKILL_A));
      assert.equal(a.sourceCommit, 'abc123');
    });
    check('knowledge profile lists matching knowledge cues only', () => {
      const cueIds = profile.knowledgeCues.map((c) => c.id);
      assert.ok(cueIds.includes('skill-skill-a'));
      assert.ok(cueIds.includes('doc-routing'));
      assert.ok(!cueIds.includes('voice-tone'), 'workspace assets are not repo knowledge cues');
    });
    check('knowledge profile reports gaps for unknown skills', () => {
      const broken = sync.buildAgentKnowledgeProfile(
        { id: 'agent-broken', skills: ['skill-a', 'no-such-skill'] },
        { skillRegistry, knowledgeIndex, manifest },
      );
      assert.equal(broken.profileComplete, false);
      assert.deepEqual(broken.gaps, [{ skillId: 'no-such-skill', gap: 'UNKNOWN_SKILL' }]);
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  // --- freshness report ----------------------------------------------------
  {
    const f = makeFixture();
    const reportCurrent = sync.buildFreshnessReport({
      sourceRoot: f.upstream,
      registry: f.registry,
      agentRegistry: f.agentRegistry,
      registryRoot: f.registryRoot,
      now: () => '2026-12-18T00:00:00.000Z',
    });
    check('fresh report: all skills current with upstream available', () => {
      assert.equal(reportCurrent.upstream.sourceAvailable, true);
      assert.equal(reportCurrent.upstream.comparison, 'HASH_COMPARED');
      assert.equal(reportCurrent.skills.outdated, 0);
      assert.equal(reportCurrent.skills.newDiscovered, 1, 'skill-b is new upstream');
      assert.equal(reportCurrent.skills.brokenReferences, 0);
    });
    check('fresh report: agents with unknown references need update', () => {
      const broken = reportCurrent.agents.needingUpdate.find((a) => a.agentId === 'agent-broken');
      assert.ok(broken, 'agent-broken must be flagged');
      assert.equal(reportCurrent.agents.current, reportCurrent.agents.total - reportCurrent.agents.needingUpdate.length);
    });

    makeSkill(f.upstream, 'skill-a', SKILL_A_V2);
    const reportStale = sync.buildFreshnessReport({
      sourceRoot: f.upstream,
      registry: f.registry,
      agentRegistry: f.agentRegistry,
      registryRoot: f.registryRoot,
    });
    check('stale report: modified skill counted as outdated', () => {
      assert.equal(reportStale.skills.outdated, 1);
      const staleIds = reportStale.agents.needingUpdate.map((a) => a.agentId);
      assert.ok(staleIds.includes('agent-one'));
      assert.ok(staleIds.includes('agent-two'));
    });

    const reportNoSource = sync.buildFreshnessReport({
      sourceRoot: null,
      registry: f.registry,
      agentRegistry: f.agentRegistry,
      registryRoot: f.registryRoot,
    });
    check('report without source honestly marks upstream NOT_CHECKED', () => {
      assert.equal(reportNoSource.upstream.sourceAvailable, false);
      assert.equal(reportNoSource.upstream.comparison, 'NOT_CHECKED');
      assert.equal(reportNoSource.upstream.reason, 'NO_SOURCE_CHECKOUT');
    });
    check('report with a bad source records a failure, not a crash', () => {
      const bad = sync.buildFreshnessReport({ sourceRoot: join(f.base, 'missing') });
      assert.equal(bad.upstream.sourceAvailable, false);
      assert.equal(bad.failures.length, 1);
      assert.equal(bad.failures[0].stage, 'SOURCE_DISCOVERED');
    });
    rmSync(f.base, { recursive: true, force: true });
  }

  console.log(`Skill synchronization tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
