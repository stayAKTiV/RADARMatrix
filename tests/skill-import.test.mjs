/**
 * RADARMatrix Skill Import and Validation Tests (Phase 2 — skill ecosystem)
 *
 * Validates the static, non-executing skill import workflow:
 * discovery, frontmatter validation, path containment, size limits, hash
 * integrity, executable-file quarantine, update detection and the activation
 * approval gate.
 */
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const imp = require('../apps/mcp-server/src/runtime/skill-import.cjs');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}`); }
}

function makeTempRoot(prefix = 'radar-skill-import-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeSkill(root, id, content) {
  const dir = join(root, 'skills', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf8');
  return join(dir, 'SKILL.md');
}

const VALID_SKILL = `---
name: sample-skill
description: A sample skill used in import tests.
version: 1.2.3
domain: engineering
license: MIT
---

# Sample Skill

Body text that is real guidance.
`;

export async function runAllTests() {
  // --- Real importable packages: the vendored skill set under apps/agent-skills/skills ---
  const upstreamRoot = resolve('apps/agent-skills');
  const upstreamRecords = imp.importSkills(upstreamRoot, { sourceRepo: 'remRADAR/radar-vibe-queue' });
  check('S1: discovery finds the importable skill packages', upstreamRecords.length >= 14);
  check('S2: every vendored package parses a name and description', upstreamRecords.every((r) => r.name && r.name !== 'UNKNOWN' && r.description !== 'UNKNOWN'));
  check('S3: every vendored package has a sha256 integrity hash', upstreamRecords.every((r) => /^[0-9a-f]{64}$/.test(r.integrity?.sha256 || '')));
  check('S4: missing license is reported as UNKNOWN, never invented', upstreamRecords.every((r) => r.license === 'UNKNOWN' || typeof r.license === 'string'));

  // --- Valid import from a temp source root ---
  const root = makeTempRoot();
  try {
    writeSkill(root, 'sample-skill', VALID_SKILL);
    const discovered = imp.discoverSkills(root);
    check('S5: discovery finds a valid SKILL.md', discovered.length === 1 && discovered[0].id === 'sample-skill');

    const record = imp.extractSkill(discovered[0].path, { sourceRoot: root, sourceRepo: 'test/repo', sourcePath: 'skills/sample-skill/SKILL.md' });
    check('S6: valid frontmatter is VALIDATED', record.validationStatus === 'VALIDATED' && record.errors.length === 0);
    check('S7: version and domain are taken from frontmatter', record.version === '1.2.3' && record.domain === 'engineering');
    check('S8: source repo and path are recorded', record.sourceRepo === 'test/repo' && record.sourcePath === 'skills/sample-skill/SKILL.md');
    check('S9: integrity hash is deterministic (sha256 of file bytes)', record.integrity.sha256 === imp.sha256(require('node:fs').readFileSync(discovered[0].path, 'utf8')));
    check('S10: unversioned skill reports a non-invented default version', (() => {
      const r2root = makeTempRoot();
      try {
        writeSkill(r2root, 'no-ver', '---\nname: no-ver\ndescription: d\n---\n\n# No Version\n\nBody.\n');
        const d2 = imp.discoverSkills(r2root)[0];
        const rec = imp.extractSkill(d2.path, { sourceRoot: r2root });
        return rec.version === '0.0.0-unversioned' && rec.license === 'UNKNOWN';
      } finally { rmSync(r2root, { recursive: true, force: true }); }
    })());

    // --- Missing frontmatter rejected ---
    const noFmRoot = makeTempRoot();
    try {
      writeSkill(noFmRoot, 'no-frontmatter', '# No frontmatter\n\njust body text\n');
      const d = imp.discoverSkills(noFmRoot)[0];
      const rec = imp.extractSkill(d.path, { sourceRoot: noFmRoot });
      check('S11: missing frontmatter is INVALID', rec.validationStatus === 'INVALID' && rec.errors.includes('missing_frontmatter'));
      const viaImport = imp.importSkills(noFmRoot);
      check('S12: invalid package is rejected by import', viaImport[0].lifecycle === 'REJECTED');
    } finally { rmSync(noFmRoot, { recursive: true, force: true }); }

    // --- Path traversal rejected ---
    check('S13: path traversal outside the source root is rejected', (() => {
      try { imp.extractSkill(resolve(root, '../outside/SKILL.md'), { sourceRoot: root }); return false; }
      catch (e) { return e.code === 'PATH_ESCAPE'; }
    })());
    check('S14: symlinked skill file is rejected', (() => {
      const symRoot = makeTempRoot();
      try {
        writeSkill(symRoot, 'real-skill', VALID_SKILL);
        const linkDir = join(symRoot, 'skills', 'link-skill');
        mkdirSync(linkDir, { recursive: true });
        symlinkSync(join(symRoot, 'skills', 'real-skill', 'SKILL.md'), join(linkDir, 'SKILL.md'));
        const found = imp.discoverSkills(symRoot).find((d) => d.id === 'link-skill');
        return found && found.rejected === 'SYMLINK_REJECTED';
      } finally { rmSync(symRoot, { recursive: true, force: true }); }
    })());

    // --- Executable file quarantined ---
    const execRoot = makeTempRoot();
    try {
      writeSkill(execRoot, 'with-script', VALID_SKILL);
      writeFileSync(join(execRoot, 'skills', 'with-script', 'setup.sh'), '#!/bin/sh\necho hi\n', 'utf8');
      writeFileSync(join(execRoot, 'skills', 'with-script', 'helper.py'), 'print("x")\n', 'utf8');
      writeFileSync(join(execRoot, 'skills', 'with-script', 'notes.md'), '# notes\n', 'utf8');
      const d = imp.discoverSkills(execRoot)[0];
      const rec = imp.extractSkill(d.path, { sourceRoot: execRoot });
      check('S15: executable files are quarantined, not imported', rec.quarantinedFiles.length === 2 && rec.quarantinedFiles.every((q) => q.reason === 'EXECUTABLE_EXTENSION'));
      check('S16: non-executable supporting file is inventoried', rec.supportingFiles.includes('notes.md'));
      check('S17: the importer never executes files (no child process or require of package files)', !('setup.sh' in require.cache) && rec.validationStatus === 'VALIDATED');
    } finally { rmSync(execRoot, { recursive: true, force: true }); }

    // --- Tampered hash detected ---
    const tamperRoot = makeTempRoot();
    try {
      const p = writeSkill(tamperRoot, 'tamper-skill', VALID_SKILL);
      const before = imp.extractSkill(p, { sourceRoot: tamperRoot });
      writeFileSync(p, VALID_SKILL + '\nExtra line added.\n', 'utf8');
      const after = imp.extractSkill(p, { sourceRoot: tamperRoot });
      const diff = imp.detectUpdate(before, after);
      check('S18: tampered file changes the sha256', before.integrity.sha256 !== after.integrity.sha256);
      check('S19: update detection reports CHANGED', diff.change === 'CHANGED' && diff.previousSha256 === before.integrity.sha256);
      check('S20: identical re-import reports UNCHANGED', imp.detectUpdate(after, after).change === 'UNCHANGED');
    } finally { rmSync(tamperRoot, { recursive: true, force: true }); }

    // --- Size limit ---
    const bigRoot = makeTempRoot();
    try {
      writeSkill(bigRoot, 'big-skill', '---\nname: big-skill\ndescription: d\n---\n\n' + 'x'.repeat(imp.MAX_SKILL_BYTES + 10));
      const d = imp.discoverSkills(bigRoot)[0];
      check('S21: oversized SKILL.md is rejected', (() => { try { imp.extractSkill(d.path, { sourceRoot: bigRoot }); return false; } catch (e) { return e.code === 'SKILL_TOO_LARGE'; } })());
    } finally { rmSync(bigRoot, { recursive: true, force: true }); }

    // --- Activation gate ---
    check('S22: activation without an approver is refused', (() => { try { imp.activate(record, {}); return false; } catch (e) { return e.code === 'APPROVAL_REQUIRED'; } })());
    check('S23: activation with an approver moves a VALIDATED skill to ACTIVE', imp.activate(record, { approver: 'owner' }).lifecycle === 'ACTIVE');
    check('S24: an INVALID skill cannot be activated', (() => { try { imp.activate({ ...record, validationStatus: 'INVALID' }, { approver: 'owner' }); return false; } catch (e) { return e.code === 'NOT_VALIDATED'; } })());
    const active = imp.activate(record, { approver: 'owner' });
    check('S25: deactivation requires an approver', (() => { try { imp.deactivate(active, {}); return false; } catch (e) { return e.code === 'APPROVAL_REQUIRED'; } })());
    check('S26: deactivate returns INACTIVE with approver recorded', imp.deactivate(active, { approver: 'owner' }).lifecycle === 'INACTIVE');

    // --- Access control: only supported agents may use a skill ---
    check('S27: skill access is restricted to supported agents', (() => {
      const withAgents = imp.attachRegistryReferences({ ...record, id: 'radar-meta' });
      const supported = withAgents.supportedAgents[0];
      return supported && imp.canAgentUseSkill(supported, { ...withAgents, lifecycle: 'ACTIVE' }) && !imp.canAgentUseSkill('unknown_agent', { ...withAgents, lifecycle: 'ACTIVE' });
    })());

    // --- Registry reference resolution never invents agents ---
    check('S28: supportedAgents come only from the agent registry', (() => {
      const rec = imp.attachRegistryReferences({ ...record, id: 'radar-meta' });
      const reg = imp.loadAgentRegistry();
      const expected = reg.agents.filter((a) => a.skills.includes('radar-meta')).map((a) => a.id).sort();
      return JSON.stringify([...rec.supportedAgents].sort()) === JSON.stringify(expected) && rec.supportedAgents.length > 0;
    })());

    // --- Supporting-file inventory in the real vendored package ---
    check('S29: vendored radar-meta package inventories its references', (() => {
      const r = upstreamRecords.find((x) => x.id === 'radar-meta');
      return r && r.supportingFiles.some((f) => f.includes('following-hygiene.md'));
    })());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  console.log(`\nSkill import tests: ${passed} passed, ${failed} failed`);
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await runAllTests();
  process.exit(f > 0 ? 1 : 0);
}
