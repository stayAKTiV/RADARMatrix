/**
 * RADAR Sonic Engine Project Registration & Skill Tests
 *
 * Verifies the authoritative registration of the RADAR Sonic Engine project
 * and its specialist skill inside RADARMatrix:
 *   - project record registration and schema
 *   - skill schema, manifest registration, discovery and retrieval
 *   - agent-to-skill mapping and knowledge-source provenance
 *   - reference integrity, source freshness and synchronization behaviour
 *   - version and hash verification
 *   - practical retrieval questions answered from registered knowledge
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const masterAgent = require('../apps/mcp-server/src/runtime/master-agent.cjs');
const eco = require('../apps/mcp-server/src/runtime/agent-ecosystem.cjs');
const skillSync = require('../apps/mcp-server/src/runtime/skill-sync.cjs');

const ROOT = resolve(import.meta.dirname, '..');
const REGISTRY = JSON.parse(readFileSync(resolve(ROOT, 'apps/agent-skills/registry.json'), 'utf8'));
const AGENT_REGISTRY = JSON.parse(readFileSync(resolve(ROOT, 'apps/agent-skills/agent-registry.json'), 'utf8'));
const KNOWLEDGE_INDEX = JSON.parse(readFileSync(resolve(ROOT, 'apps/agent-skills/knowledge-index.json'), 'utf8'));
const MANIFEST = JSON.parse(readFileSync(resolve(ROOT, 'apps/agent-skills/skill-manifest.json'), 'utf8'));

const project = (REGISTRY.projects || []).find((p) => p.id === 'radar-sonic-engine');
const skillEntry = (REGISTRY.skills || []).find((s) => s.id === 'radar-sonic-engine');
const skillText = existsSync(resolve(ROOT, 'apps/agent-skills/skills/radar-sonic-engine/SKILL.md'))
  ? readFileSync(resolve(ROOT, 'apps/agent-skills/skills/radar-sonic-engine/SKILL.md'), 'utf8')
  : '';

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

  // --- project registration ------------------------------------------------
  check('project record is registered in the canonical registry', () => {
    assert.ok(project, 'radar-sonic-engine project record missing from registry.json projects');
  });
  check('project record carries the required identity fields', () => {
    assert.equal(project.classification, 'RADARCHARTS_PROJECT');
    assert.equal(project.domain, 'AUDIO_INTELLIGENCE_AND_SOUND_ENGINEERING');
    assert.equal(project.parentOrganisation, 'ROYAL_EMPIRE_MANAGEMENT');
    assert.equal(project.parentBrand, 'RADARCHARTS_BY_REM');
    assert.equal(project.skillId, 'radar-sonic-engine');
    assert.equal(project.version, '1.0.0');
    assert.equal(project.status, 'REGISTERED');
  });
  check('project record links documentation, agents, history and provenance', () => {
    assert.ok(project.documentation.length >= 7, 'expected skill + 6 references');
    assert.deepEqual(project.relatedAgents, ['radar_sonic_engine']);
    assert.ok(Array.isArray(project.implementationHistory) && project.implementationHistory.length >= 1);
    assert.ok(project.provenance && project.provenance.registeredAt);
    assert.ok(Array.isArray(project.roadmap) && project.roadmap.length >= 1);
  });
  check('project record preserves all established product requirements', () => {
    const reqs = project.productRequirements.join(' ');
    assert.ok(/explicit user activation/i.test(reqs));
    assert.ok(/55%/.test(reqs));
    assert.ok(/one central audio controller/i.test(reqs));
    assert.ok(/foreground media takes priority/i.test(reqs));
    assert.ok(/iOS Safari/i.test(reqs));
    assert.ok(/day\/night selection controls/i.test(reqs));
  });

  // --- skill schema and registration --------------------------------------
  check('skill is registered with sourcePath equal to canonical file', () => {
    assert.ok(skillEntry, 'skill entry missing from registry.json skills');
    assert.equal(skillEntry.sourcePath, skillEntry.file);
    assert.equal(skillEntry.file, 'skills/radar-sonic-engine/SKILL.md');
  });
  check('skill is a Matrix-local extension preserved by synchronization', () => {
    assert.equal(skillEntry.localExtension, true);
    assert.equal(skillEntry.projectId, 'radar-sonic-engine');
    assert.equal(skillEntry.syncState, 'ACTIVE');
    assert.equal(skillEntry.deprecated, false);
  });
  check('skill frontmatter is present and well-formed', () => {
    assert.ok(skillText.startsWith('---'), 'missing frontmatter');
    const fm = skillSync.parseFrontmatter(skillText);
    assert.equal(fm.present, true);
    assert.equal(fm.data.name, 'radar-sonic-engine');
    assert.ok(fm.data.description.length > 40);
  });
  check('skill covers required sections A-H and product requirements', () => {
    for (const section of ['## A. Project identity', '## B. Ambient audio intelligence', '## C. Circadian', '## D. Central audio controller', '## E. Audio priority management', '## F. Web audio engineering', '## G. Mobile and iOS compatibility', '## H. Audio performance and quality', '## Product requirements']) {
      assert.ok(skillText.includes(section), `missing section: ${section}`);
    }
  });

  // --- manifest registration, discovery and retrieval ----------------------
  check('skill and all six references are registered in the manifest with hashes', () => {
    const manifestSkill = MANIFEST.skills.find((s) => s.id === 'radar-sonic-engine');
    assert.ok(manifestSkill, 'skill missing from manifest');
    assert.match(manifestSkill.sha256, /^[0-9a-f]{64}$/);
    const bindings = REGISTRY.resources.referenceBindings['radar-sonic-engine'] || [];
    assert.equal(bindings.length, 6);
    for (const ref of bindings) {
      assert.ok(MANIFEST.references.some((r) => r.file === ref), `reference missing from manifest: ${ref}`);
      assert.ok(existsSync(resolve(ROOT, 'apps/agent-skills', ref)), `reference file missing on disk: ${ref}`);
    }
  });
  check('manifest hash matches the actual skill file bytes', () => {
    const manifestSkill = MANIFEST.skills.find((s) => s.id === 'radar-sonic-engine');
    assert.equal(manifestSkill.sha256, skillSync.sha256(skillText));
    assert.equal(manifestSkill.bytes, Buffer.byteLength(skillText, 'utf8'));
  });
  check('skill is retrievable through the master-agent skill bundle loader', () => {
    const bundle = masterAgent.loadSkillBundle('radar-sonic-engine');
    assert.ok(bundle.skill.content.includes('RADAR Sonic Engine Intelligence'));
    assert.equal(bundle.references.length, 6, 'expected all six bound references in the bundle');
    assert.ok(bundle.fileHashes.references.every((r) => /^[0-9a-f]{64}$/.test(r.sha256)));
  });
  check('skill discovery via the canonical registry resolves the skill file', () => {
    const resolved = eco.resolveSkill('radar-sonic-engine');
    assert.equal(resolved.skill.id, 'radar-sonic-engine');
    assert.ok(existsSync(resolved.file));
  });

  // --- agent-to-skill mapping ----------------------------------------------
  check('radar_sonic_engine agent is connected to the skill and validates', () => {
    const agent = AGENT_REGISTRY.agents.find((a) => a.id === 'radar_sonic_engine');
    assert.ok(agent.skills.includes('radar-sonic-engine'));
    const skillIds = new Set(REGISTRY.skills.map((s) => s.id));
    assert.deepEqual(eco.validateAgent(agent, { skillIds }), []);
  });
  check('skill is not indiscriminately assigned to unrelated agents', () => {
    const assigned = AGENT_REGISTRY.agents.filter((a) => (a.skills || []).includes('radar-sonic-engine')).map((a) => a.id);
    assert.deepEqual(assigned, ['radar_sonic_engine']);
  });
  check('project record relatedAgents matches the actual skill assignments', () => {
    const assigned = AGENT_REGISTRY.agents.filter((a) => (a.skills || []).includes('radar-sonic-engine')).map((a) => a.id);
    assert.deepEqual([...project.relatedAgents].sort(), assigned.sort());
  });

  // --- knowledge-source provenance and reference integrity -----------------
  check('knowledge index contains project, skill and reference cues', () => {
    const ids = new Set(KNOWLEDGE_INDEX.cues.map((c) => c.id));
    for (const id of ['project-radar-sonic-engine', 'skill-radar-sonic-engine', 'reference-sonic-audio-engineering', 'reference-sonic-ambient-design', 'reference-sonic-browser-audio', 'reference-sonic-audio-analysis', 'reference-sonic-production', 'reference-sonic-technical-sources']) {
      assert.ok(ids.has(id), `missing knowledge cue: ${id}`);
    }
    assert.ok(KNOWLEDGE_INDEX.cueTypes.includes('project-record'));
  });
  check('every registered reference file exists and every cue file resolves', () => {
    for (const ref of REGISTRY.resources.referenceBindings['radar-sonic-engine']) {
      assert.ok(existsSync(resolve(ROOT, 'apps/agent-skills', ref)), `missing reference: ${ref}`);
    }
    for (const cue of KNOWLEDGE_INDEX.cues.filter((c) => c.file && c.id.includes('sonic') || c.id === 'skill-radar-sonic-engine' || c.id === 'project-radar-sonic-engine')) {
      if (cue.file) assert.ok(existsSync(resolve(ROOT, 'apps/agent-skills', cue.file)), `cue file missing: ${cue.file}`);
    }
  });
  check('technical sources register records provenance and adoption status', () => {
    const sources = readFileSync(resolve(ROOT, 'apps/agent-skills/skills/radar-sonic-engine/references/technical-sources.md'), 'utf8');
    for (const name of ['MDN Web Audio API', 'Tone.js', 'Howler.js', 'FFmpeg', 'Essentia', 'librosa', 'JUCE', 'RNNoise', 'SuperCollider']) {
      assert.ok(sources.includes(name), `missing source: ${name}`);
    }
    assert.ok(sources.includes('Documentation-only'), 'adoption status must be recorded');
    assert.ok(sources.includes('pending'), 'verification status must be recorded honestly');
  });

  // --- synchronization behaviour and freshness -----------------------------
  check('synchronization engine classifies the skill as a preserved local extension', () => {
    const classification = skillSync.classifySkills({
      registrySkills: REGISTRY.skills,
      upstreamSkills: [],
      registryRoot: resolve(ROOT, 'apps/agent-skills'),
    });
    assert.ok(classification.local_extensions.includes('radar-sonic-engine'));
    assert.ok(!classification.modified.some((m) => m.id === 'radar-sonic-engine'));
    assert.ok(!classification.removed_upstream.includes('radar-sonic-engine'));
  });
  check('freshness report counts the skill and keeps agents honest', () => {
    const report = skillSync.buildFreshnessReport({
      registry: REGISTRY,
      agentRegistry: AGENT_REGISTRY,
      knowledgeIndex: KNOWLEDGE_INDEX,
      manifest: MANIFEST,
      registryRoot: resolve(ROOT, 'apps/agent-skills'),
    });
    assert.equal(report.skills.total, REGISTRY.skills.length);
    assert.equal(report.upstream.comparison, 'NOT_CHECKED');
  });
  check('agent knowledge profile resolves the skill with provenance', () => {
    const agent = AGENT_REGISTRY.agents.find((a) => a.id === 'radar_sonic_engine');
    const profile = skillSync.buildAgentKnowledgeProfile(agent, {
      skillRegistry: REGISTRY,
      knowledgeIndex: KNOWLEDGE_INDEX,
      manifest: MANIFEST,
    });
    const skill = profile.skills.find((s) => s.id === 'radar-sonic-engine');
    assert.equal(skill.resolved, true);
    assert.equal(skill.localExtension, true);
    assert.ok(skill.contentHash, 'expected content hash from registry or manifest');
  });

  // --- practical retrieval questions ---------------------------------------
  const projectText = JSON.stringify(project);
  check('Q1/Q2: what is RADAR Sonic Engine and its primary purpose?', () => {
    assert.ok(project.description.includes('ambient audio and soundscape orchestration'));
    assert.ok(project.description.includes('RADARCharts digital experience'));
    assert.ok(skillText.includes('immersive sonic identity'));
  });
  check('Q3: what is the maximum ambient volume?', () => {
    assert.ok(project.productRequirements.some((r) => r.includes('55%')));
    assert.ok(skillText.includes('Maximum ambient volume is 55%'));
  });
  check('Q4: how does it manage foreground media?', () => {
    assert.ok(project.productRequirements.some((r) => /Foreground media takes priority/i.test(r)));
    assert.ok(skillText.includes('ambient audio yields and restores appropriately'));
  });
  check('Q5: how should its central audio controller work?', () => {
    assert.ok(project.productRequirements.some((r) => /one central audio controller/i.test(r)));
    assert.ok(skillText.includes('one authoritative audio controller'));
    assert.ok(skillText.includes('AudioContext'));
  });
  check('Q6: what mobile browser limitations must be considered?', () => {
    assert.ok(skillText.includes('iOS Safari'));
    assert.ok(skillText.includes('user gesture'));
    assert.ok(skillText.includes('Bluetooth'));
  });
  check('Q7: how does time-aware atmospheric audio work?', () => {
    assert.ok(skillText.includes('Morning, daytime, evening and night soundscapes'));
    assert.ok(skillText.includes('local time'));
    assert.ok(skillText.includes('never cause abrupt audio interruptions'));
  });
  check('Q8: which technical references support implementation?', () => {
    const bundle = masterAgent.loadSkillBundle('radar-sonic-engine');
    const sourcesRef = bundle.references.find((r) => r.file.endsWith('technical-sources.md'));
    assert.ok(sourcesRef, 'technical sources reference must be retrievable in the bundle');
    assert.ok(sourcesRef.content.includes('MDN Web Audio API'));
  });
  check('Q9: which agents are authorised to retrieve the skill?', () => {
    const assigned = AGENT_REGISTRY.agents.filter((a) => (a.skills || []).includes('radar-sonic-engine')).map((a) => a.id);
    assert.deepEqual(assigned, ['radar_sonic_engine']);
    assert.ok(project.relatedAgents.includes('radar_sonic_engine'));
  });
  check('Q10: which version of the skill is currently active?', () => {
    assert.equal(skillEntry.version, '1.0.0');
    assert.equal(skillEntry.syncState, 'ACTIVE');
    assert.equal(project.version, '1.0.0');
  });

  // --- master-agent load includes the new knowledge honestly ---------------
  check('master-agent load resolves the project-record cue against the registry', () => {
    const load = masterAgent.loadMasterAgent({ instruction: 'load agent from the repo' });
    const cue = load.cues.find((c) => c.id === 'project-radar-sonic-engine');
    assert.ok(cue, 'project cue missing from load');
    assert.equal(cue.resolved, true, `project cue must resolve: ${cue.detail}`);
    assert.ok(cue.detail.includes('radar-sonic-engine'));
  });

  console.log(`RADAR Sonic Engine tests: ${passed} passed, ${failed} failed`);
  return { failed };
}
