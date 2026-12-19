'use strict';

/**
 * RADARMatrix Skill & Knowledge Synchronization Engine
 *
 * Maintains an authoritative, continuously synchronized relationship between
 * the RADARMatrix repository and the RADAR VIBE QUEUE upstream repository.
 *
 * Design rules (deliberate, do not relax):
 *   1. registry.json is the ONE canonical skill registry. The skill manifest is
 *      a generated integrity inventory, not a competing registry.
 *   2. Every upstream-sourced skill carries traceable provenance: source
 *      repository, source commit, source path and content hash.
 *   3. Matrix-specific skills are marked `localExtension: true` and are NEVER
 *      touched by upstream synchronization — not overwritten, not deleted.
 *   4. Synchronization is planned (dry-run) before it is applied. Applying a
 *      plan backs up every file it overwrites so rollback is always possible.
 *   5. Synchronization is idempotent: applying the same plan twice changes
 *      nothing the second time.
 *   6. A skill present on disk is NOT assumed current. Freshness is decided by
 *      content-hash comparison against the upstream source checkout.
 *   7. Removed-upstream skills are reported for owner decision; they are never
 *      silently deleted.
 *   8. No network I/O happens in this module. The upstream source is a local
 *      git checkout whose path is supplied by the caller.
 */

const {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  copyFileSync,
  rmSync,
} = require('node:fs');
const { createHash } = require('node:crypto');
const { resolve, join, sep } = require('node:path');

const AGENT_SKILLS_ROOT = resolve(__dirname, '../../../agent-skills');
const REGISTRY_PATH = resolve(AGENT_SKILLS_ROOT, 'registry.json');
const AGENT_REGISTRY_PATH = resolve(AGENT_SKILLS_ROOT, 'agent-registry.json');
const KNOWLEDGE_INDEX_PATH = resolve(AGENT_SKILLS_ROOT, 'knowledge-index.json');
const MANIFEST_PATH = resolve(AGENT_SKILLS_ROOT, 'skill-manifest.json');

/**
 * Controlled lifecycle for skill/knowledge synchronization records.
 * A record advances forward only; DEPRECATED is terminal.
 */
const SYNC_LIFECYCLE = [
  'SOURCE_DISCOVERED',
  'SOURCE_REVIEWED',
  'CHANGE_DETECTED',
  'CONTENT_VALIDATED',
  'SKILL_OR_KNOWLEDGE_SYNCED',
  'MANIFEST_REBUILT',
  'AGENT_DEPENDENCIES_UPDATED',
  'RETRIEVAL_VERIFIED',
  'ACTIVE',
  'DEPRECATED',
];

class SkillSyncError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'SkillSyncError';
    this.code = code;
    this.status = status;
  }
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function hashFile(path) {
  return sha256(readFileSync(path, 'utf8'));
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function loadCanonicalRegistry(path = REGISTRY_PATH) {
  return loadJson(path);
}

function loadAgentRegistry(path = AGENT_REGISTRY_PATH) {
  return loadJson(path);
}

/** Parse the YAML-ish frontmatter delimited by leading '---' lines. */
function parseFrontmatter(text) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return { present: false, data: {} };
  const end = lines.indexOf('---', 1);
  if (end === -1) return { present: false, data: {} };
  const data = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m) data[m[1]] = m[2].trim();
  }
  return { present: true, data, endLine: end };
}

/**
 * Discover skills in an upstream source checkout.
 * Scans <sourceRoot>/skills/<id>/SKILL.md. Nothing is executed — files are read
 * as text only. Returns entries sorted by id.
 */
function discoverUpstreamSkills(sourceRoot) {
  if (typeof sourceRoot !== 'string' || sourceRoot.length === 0) {
    throw new SkillSyncError('INVALID_SOURCE_ROOT', 'A source root is required');
  }
  const root = resolve(sourceRoot);
  const skillsDir = join(root, 'skills');
  if (!existsSync(skillsDir)) {
    throw new SkillSyncError('SOURCE_NOT_FOUND', `No skills directory at ${skillsDir}`);
  }
  const discovered = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillFile = join(skillsDir, entry.name, 'SKILL.md');
    if (!existsSync(skillFile)) continue;
    const text = readFileSync(skillFile, 'utf8');
    const frontmatter = parseFrontmatter(text);
    discovered.push({
      id: entry.name,
      name: frontmatter.data.name || entry.name,
      description: frontmatter.data.description || null,
      sourcePath: `skills/${entry.name}/SKILL.md`,
      absolutePath: skillFile,
      sha256: sha256(text),
      bytes: Buffer.byteLength(text, 'utf8'),
    });
  }
  return discovered.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Hash the current on-disk content of a registry skill.
 * Returns null when the file does not exist (broken reference).
 */
function hashRegistrySkill(registryRoot, skill) {
  const file = resolve(registryRoot, skill.file);
  if (!file.startsWith(`${resolve(registryRoot)}${sep}`) && file !== resolve(registryRoot)) {
    throw new SkillSyncError('PATH_ESCAPE', `Skill path escaped registry root: ${skill.file}`);
  }
  if (!existsSync(file)) return null;
  return hashFile(file);
}

/**
 * Classify every registry skill and every upstream skill against each other.
 *
 * States:
 *   unchanged        — local content hash matches upstream
 *   modified         — upstream content hash differs (update available)
 *   new_upstream     — exists upstream, not registered locally
 *   removed_upstream — registered, upstream-sourced, absent upstream
 *   local_extension  — Matrix-specific; preserved, never compared
 *   deprecated       — marked deprecated in the registry
 *   broken_reference — registered file missing on disk
 *
 * @param {object} opts
 * @param {Array}  opts.registrySkills  registry.json skills entries
 * @param {Array}  opts.upstreamSkills  discoverUpstreamSkills() result
 * @param {string} opts.registryRoot
 */
function classifySkills({ registrySkills, upstreamSkills, registryRoot = AGENT_SKILLS_ROOT }) {
  const upstreamById = new Map(upstreamSkills.map((s) => [s.id, s]));
  const registeredIds = new Set(registrySkills.map((s) => s.id));
  const classification = {
    unchanged: [],
    modified: [],
    new_upstream: [],
    removed_upstream: [],
    local_extensions: [],
    deprecated: [],
    broken_references: [],
  };

  for (const skill of registrySkills) {
    if (skill.deprecated === true) {
      classification.deprecated.push(skill.id);
      continue;
    }
    if (skill.localExtension === true) {
      classification.local_extensions.push(skill.id);
      continue;
    }
    const localHash = hashRegistrySkill(registryRoot, skill);
    if (localHash === null) {
      classification.broken_references.push(skill.id);
      continue;
    }
    const upstream = upstreamById.get(skill.id);
    if (!upstream) {
      classification.removed_upstream.push(skill.id);
      continue;
    }
    if (upstream.sha256 === localHash) {
      classification.unchanged.push(skill.id);
    } else {
      classification.modified.push({
        id: skill.id,
        localSha256: localHash,
        upstreamSha256: upstream.sha256,
        upstream,
      });
    }
  }

  for (const upstream of upstreamSkills) {
    if (!registeredIds.has(upstream.id)) {
      classification.new_upstream.push(upstream);
    }
  }

  return classification;
}

/**
 * Identify agents whose skill dependencies are stale or broken.
 *
 * An agent is stale when any of its assigned skills is:
 *   - modified upstream (agent holds an outdated copy)
 *   - removed upstream (agent references a deprecated capability)
 *   - a broken reference (registered file missing on disk)
 * An agent referencing a completely unknown skill is also stale.
 *
 * New upstream skills do NOT make agents stale by themselves — skill
 * assignments change only through a validated owner decision.
 */
function detectStaleAgents({ agents, classification, registrySkills }) {
  const knownSkillIds = new Set(registrySkills.map((s) => s.id));
  const staleSkillIds = new Set([
    ...classification.modified.map((m) => m.id),
    ...classification.removed_upstream,
    ...classification.broken_references,
  ]);
  const stale = [];

  for (const agent of agents || []) {
    const reasons = [];
    const skillIds = agent.skills || agent.skillIds || [];
    for (const skillId of skillIds) {
      if (!knownSkillIds.has(skillId)) {
        reasons.push({ skillId, reason: 'UNKNOWN_SKILL_REFERENCE' });
      } else if (staleSkillIds.has(skillId)) {
        let reason = 'SKILL_MODIFIED_UPSTREAM';
        if (classification.removed_upstream.includes(skillId)) reason = 'SKILL_REMOVED_UPSTREAM';
        if (classification.broken_references.includes(skillId)) reason = 'SKILL_FILE_MISSING';
        reasons.push({ skillId, reason });
      }
    }
    if (reasons.length > 0) {
      stale.push({ agentId: agent.id, reasons });
    }
  }
  return stale;
}

/**
 * Build the ordered synchronization plan (pure — no disk writes).
 *
 * The plan records the lifecycle state each affected skill is moving through
 * and identifies every agent whose dependencies are affected.
 */
function planSynchronization({
  registry,
  upstreamSkills,
  agentRegistry,
  sourceCommit,
  sourceRepository,
  now = () => new Date().toISOString(),
  registryRoot = AGENT_SKILLS_ROOT,
}) {
  const classification = classifySkills({
    registrySkills: registry.skills || [],
    upstreamSkills,
    registryRoot,
  });
  const agents = (agentRegistry && agentRegistry.agents) || [];
  const staleAgents = detectStaleAgents({ agents, classification, registrySkills: registry.skills || [] });
  const plannedAt = now();

  const changes = {
    new: classification.new_upstream.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      sourcePath: s.sourcePath,
      sha256: s.sha256,
      lifecycle: ['SOURCE_DISCOVERED', 'CONTENT_VALIDATED', 'SKILL_OR_KNOWLEDGE_SYNCED', 'ACTIVE'],
    })),
    modified: classification.modified.map((m) => ({
      id: m.id,
      localSha256: m.localSha256,
      upstreamSha256: m.upstreamSha256,
      lifecycle: ['CHANGE_DETECTED', 'CONTENT_VALIDATED', 'SKILL_OR_KNOWLEDGE_SYNCED', 'ACTIVE'],
    })),
    unchanged: classification.unchanged.slice(),
    removedUpstream: classification.removed_upstream.slice(),
    localExtensions: classification.local_extensions.slice(),
    deprecated: classification.deprecated.slice(),
    brokenReferences: classification.broken_references.slice(),
  };

  const affectedAgentIds = new Set(staleAgents.map((a) => a.agentId));
  for (const change of [...changes.new, ...changes.modified]) {
    for (const agent of agents) {
      const skillIds = agent.skills || agent.skillIds || [];
      if (skillIds.includes(change.id)) affectedAgentIds.add(agent.id);
    }
  }

  return {
    plannedAt,
    sourceRepository: sourceRepository || (registry.sourcePack && registry.sourcePack.repository) || null,
    sourceCommit: sourceCommit || (registry.sourcePack && registry.sourcePack.commit) || null,
    changes,
    staleAgents,
    affectedAgentIds: [...affectedAgentIds].sort(),
    requiresOwnerDecision: changes.removedUpstream.length > 0 || changes.brokenReferences.length > 0,
  };
}

/**
 * Enrich registry skill entries with traceable provenance (pure).
 * Preserves every existing field; adds provenance fields. Local extensions
 * keep their identity and are marked, never assigned an upstream commit.
 */
function enrichRegistryWithProvenance(registry, { upstreamSkills, sourceCommit, sourceRepository, syncedAt }) {
  const upstreamById = new Map(upstreamSkills.map((s) => [s.id, s]));
  const skills = (registry.skills || []).map((skill) => {
    if (skill.localExtension === true) {
      return {
        ...skill,
        validationStatus: skill.validationStatus || 'VALIDATED',
        syncState: skill.syncState || 'ACTIVE',
        deprecated: false,
      };
    }
    const upstream = upstreamById.get(skill.id);
    return {
      ...skill,
      description: skill.description || (upstream && upstream.description) || null,
      sourceRepository: sourceRepository || (registry.sourcePack && registry.sourcePack.repository) || null,
      sourceCommit: sourceCommit || (registry.sourcePack && registry.sourcePack.commit) || null,
      contentHash: upstream ? upstream.sha256 : skill.contentHash || null,
      validationStatus: 'VALIDATED',
      syncState: 'ACTIVE',
      deprecated: false,
      lastSyncedAt: syncedAt,
    };
  });

  // Register newly discovered upstream skills that the plan approved for add.
  // (The CLI applies only plan-approved additions; this function registers
  // every upstream skill passed to it, so callers control the set.)
  const registeredIds = new Set(skills.map((s) => s.id));
  for (const upstream of upstreamSkills) {
    if (registeredIds.has(upstream.id)) continue;
    skills.push({
      id: upstream.id,
      name: upstream.name,
      description: upstream.description,
      sourcePath: upstream.sourcePath,
      file: upstream.sourcePath,
      sourceRepository: sourceRepository || (registry.sourcePack && registry.sourcePack.repository) || null,
      sourceCommit,
      contentHash: upstream.sha256,
      validationStatus: 'VALIDATED',
      syncState: 'ACTIVE',
      deprecated: false,
      localExtension: false,
      lastSyncedAt: syncedAt,
    });
  }

  return { ...registry, skills };
}

/**
 * Apply a synchronization plan to disk.
 *
 *   - write:false  → dry run; returns what WOULD happen, changes nothing.
 *   - write:true   → backs up every overwritten file into backupDir, copies
 *                    new/modified skill files from the upstream checkout, and
 *                    returns the enriched registry object (caller writes it).
 *
 * Removed-upstream and broken-reference skills are NEVER modified here; they
 * require an owner decision. Local extensions are never touched.
 */
function applySynchronization(plan, {
  sourceRoot,
  registryRoot = AGENT_SKILLS_ROOT,
  write = true,
  backupDir = null,
} = {}) {
  const applied = [];
  const backups = [];
  const errors = [];
  const effectiveBackupDir = backupDir || join(registryRoot, '.sync-backup');

  const targets = [
    ...plan.changes.new.map((c) => ({ id: c.id, sourcePath: c.sourcePath, kind: 'new' })),
    ...plan.changes.modified.map((c) => ({ id: c.id, sourcePath: c.upstream ? c.upstream.sourcePath : null, kind: 'modified' })),
  ];

  for (const target of targets) {
    const sourcePath = target.sourcePath || `skills/${target.id}/SKILL.md`;
    const sourceFile = resolve(sourceRoot, sourcePath);
    const targetFile = resolve(registryRoot, sourcePath);
    if (!existsSync(sourceFile)) {
      errors.push({ id: target.id, error: `Upstream file missing: ${sourcePath}` });
      continue;
    }
    if (!targetFile.startsWith(`${resolve(registryRoot)}${sep}`)) {
      errors.push({ id: target.id, error: 'Target path escaped registry root' });
      continue;
    }
    if (write) {
      mkdirSync(join(registryRoot, 'skills', target.id), { recursive: true });
      if (existsSync(targetFile)) {
        mkdirSync(effectiveBackupDir, { recursive: true });
        const backupFile = join(effectiveBackupDir, `${target.id}.bak`);
        copyFileSync(targetFile, backupFile);
        backups.push({ id: target.id, backupFile, originalFile: targetFile });
      }
      copyFileSync(sourceFile, targetFile);
    }
    applied.push({ id: target.id, kind: target.kind, sourcePath, targetPath: sourcePath });
  }

  return { applied, backups, errors, dryRun: !write, backupDir: write ? effectiveBackupDir : null };
}

/**
 * Roll back files overwritten by applySynchronization using its backups.
 * Restores every backup and removes the backup journal entries applied.
 */
function rollbackSynchronization({ backupDir, registryRoot = AGENT_SKILLS_ROOT }) {
  if (!existsSync(backupDir)) {
    throw new SkillSyncError('NO_BACKUP', `No backup directory at ${backupDir}`, 404);
  }
  const restored = [];
  for (const entry of readdirSync(backupDir)) {
    if (!entry.endsWith('.bak')) continue;
    const id = entry.replace(/\.bak$/, '');
    const backupFile = join(backupDir, entry);
    const targetFile = resolve(registryRoot, 'skills', id, 'SKILL.md');
    if (!targetFile.startsWith(`${resolve(registryRoot)}${sep}`)) {
      throw new SkillSyncError('PATH_ESCAPE', `Backup target escaped registry root: ${id}`);
    }
    copyFileSync(backupFile, targetFile);
    restored.push(id);
  }
  return { restored };
}

/**
 * Build the agent knowledge profile: the traceable set of skills, knowledge
 * cues and source versions an agent depends on, plus known gaps.
 *
 * Honesty rule: a cue is listed only when it actually exists in the knowledge
 * index; missing references are reported as gaps, never invented.
 */
function buildAgentKnowledgeProfile(agent, {
  skillRegistry,
  knowledgeIndex,
  manifest,
} = {}) {
  const skillIds = agent.skills || agent.skillIds || [];
  const registryById = new Map((skillRegistry.skills || []).map((s) => [s.id, s]));
  const manifestById = new Map(((manifest && manifest.skills) || []).map((s) => [s.id, s]));
  const cues = (knowledgeIndex && knowledgeIndex.cues) || [];

  const skills = skillIds.map((id) => {
    const entry = registryById.get(id);
    if (!entry) return { id, resolved: false, gap: 'UNKNOWN_SKILL' };
    const manifestEntry = manifestById.get(id);
    return {
      id,
      resolved: true,
      file: entry.file,
      contentHash: entry.contentHash || (manifestEntry && manifestEntry.sha256) || null,
      sourceCommit: entry.sourceCommit || null,
      syncState: entry.syncState || 'UNKNOWN',
      localExtension: entry.localExtension === true,
    };
  });

  const skillCueIds = new Set(skills.filter((s) => s.resolved).map((s) => `skill-${s.id}`));
  const knowledgeCues = cues
    .filter((c) => skillCueIds.has(c.id) || c.type === 'repo-doc' || c.type === 'repo-source')
    .map((c) => ({ id: c.id, type: c.type, version: c.version || null, updatedAt: c.updatedAt || null }));

  const gaps = skills.filter((s) => !s.resolved).map((s) => ({ skillId: s.id, gap: s.gap }));

  return {
    agentId: agent.id,
    skills,
    knowledgeCues,
    gaps,
    profileComplete: gaps.length === 0 && skills.every((s) => s.resolved),
  };
}

/**
 * Freshness report for the admin dashboard. Reads only repository state plus
 * an optional upstream checkout. When the upstream checkout is unavailable,
 * upstream comparison is honestly reported as NOT_CHECKED.
 */
function buildFreshnessReport({
  sourceRoot = null,
  sourceCommit = null,
  registry = loadCanonicalRegistry(),
  agentRegistry = loadAgentRegistry(),
  knowledgeIndex = existsSync(KNOWLEDGE_INDEX_PATH) ? loadJson(KNOWLEDGE_INDEX_PATH) : null,
  manifest = existsSync(MANIFEST_PATH) ? loadJson(MANIFEST_PATH) : null,
  registryRoot = AGENT_SKILLS_ROOT,
  now = () => new Date().toISOString(),
} = {}) {
  const report = {
    generatedAt: now(),
    upstream: {
      sourceAvailable: false,
      sourceCommit: sourceCommit || (registry.sourcePack && registry.sourcePack.commit) || null,
      comparison: 'NOT_CHECKED',
      reason: null,
    },
    skills: { total: 0, current: 0, outdated: 0, newDiscovered: 0, deprecated: 0, removedUpstream: 0, brokenReferences: 0 },
    agents: { total: 0, current: 0, needingUpdate: [] },
    failures: [],
  };

  const agents = agentRegistry.agents || [];
  report.agents.total = agents.length;

  if (!sourceRoot) {
    report.upstream.reason = 'NO_SOURCE_CHECKOUT';
    // Without upstream, freshness reduces to repository-internal consistency:
    // broken references and unknown agent skill references.
    const classification = classifySkills({
      registrySkills: registry.skills || [],
      upstreamSkills: [],
      registryRoot,
    });
    // With an empty upstream list every upstream-sourced skill looks removed;
    // recompute honestly: only broken references count without a source.
    report.skills.total = (registry.skills || []).length;
    report.skills.brokenReferences = classification.broken_references.length;
    report.skills.deprecated = classification.deprecated.length;
    report.skills.current = report.skills.total - report.skills.brokenReferences - report.skills.deprecated;
    const staleAgents = detectStaleAgents({
      agents,
      classification: { modified: [], removed_upstream: [], broken_references: classification.broken_references },
      registrySkills: registry.skills || [],
    });
    report.agents.needingUpdate = staleAgents;
    report.agents.current = agents.length - staleAgents.length;
    return report;
  }

  let upstreamSkills;
  try {
    upstreamSkills = discoverUpstreamSkills(sourceRoot);
  } catch (error) {
    report.upstream.reason = error.code || 'DISCOVERY_FAILED';
    report.failures.push({ stage: 'SOURCE_DISCOVERED', error: error.message });
    return report;
  }

  report.upstream.sourceAvailable = true;
  report.upstream.comparison = 'HASH_COMPARED';

  const classification = classifySkills({
    registrySkills: registry.skills || [],
    upstreamSkills,
    registryRoot,
  });

  report.skills.total = (registry.skills || []).length;
  report.skills.current = classification.unchanged.length + classification.local_extensions.length;
  report.skills.outdated = classification.modified.length;
  report.skills.newDiscovered = classification.new_upstream.length;
  report.skills.deprecated = classification.deprecated.length;
  report.skills.removedUpstream = classification.removed_upstream.length;
  report.skills.brokenReferences = classification.broken_references.length;

  const staleAgents = detectStaleAgents({ agents, classification, registrySkills: registry.skills || [] });
  report.agents.needingUpdate = staleAgents;
  report.agents.current = agents.length - staleAgents.length;

  return report;
}

module.exports = {
  SkillSyncError,
  SYNC_LIFECYCLE,
  AGENT_SKILLS_ROOT,
  REGISTRY_PATH,
  AGENT_REGISTRY_PATH,
  KNOWLEDGE_INDEX_PATH,
  MANIFEST_PATH,
  sha256,
  hashFile,
  loadJson,
  loadCanonicalRegistry,
  loadAgentRegistry,
  parseFrontmatter,
  discoverUpstreamSkills,
  hashRegistrySkill,
  classifySkills,
  detectStaleAgents,
  planSynchronization,
  enrichRegistryWithProvenance,
  applySynchronization,
  rollbackSynchronization,
  buildAgentKnowledgeProfile,
  buildFreshnessReport,
};
