'use strict';

/**
 * RADARMatrix Skill Import and Validation Workflow (Phase 2 — skill ecosystem)
 *
 * Imports skill packages from an external source repository (for example the
 * vendored remRADAR/radar-vibe-queue checkout) into a governed, validated,
 * versioned skill record.
 *
 * Security posture:
 *   - STATIC ONLY. This module never require()s, imports or executes any file
 *     discovered inside a skill package. Skill content is read as text and
 *     parsed as frontmatter; nothing in the package is evaluated.
 *   - Path containment: every resolved path must stay inside the declared
 *     source root. Symlinks are rejected (lstat check) so a package cannot
 *     point the importer outside the tree.
 *   - Size limit: a SKILL.md larger than MAX_SKILL_BYTES is rejected.
 *   - Executable-type files inside a package (.sh, .js, .py, .cjs, .mjs, .ts,
 *     .exe, .bat, .ps1, .rb, .pl) are QUARANTINED: they are reported but never
 *     imported, copied or referenced as loadable content.
 *   - Integrity: a sha256 is computed over the SKILL.md bytes; re-importing a
 *     changed file is detected and reported as an update.
 *
 * Honesty rules:
 *   - Missing fields are reported as UNKNOWN / "0.0.0-unversioned" — never
 *     invented.
 *   - A discovered skill is not ACTIVATED without an explicit approver.
 */

const { readFileSync, readdirSync, lstatSync, statSync, existsSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { resolve, relative, sep, join, extname } = require('node:path');

const AGENT_SKILLS_ROOT = resolve(__dirname, '../../../agent-skills');
const AGENT_REGISTRY_PATH = resolve(AGENT_SKILLS_ROOT, 'agent-registry.json');
const SKILL_REGISTRY_PATH = resolve(AGENT_SKILLS_ROOT, 'registry.json');

const MAX_SKILL_BYTES = 256 * 1024;

const EXECUTABLE_EXTENSIONS = new Set([
  '.sh', '.bash', '.zsh', '.js', '.mjs', '.cjs', '.ts', '.py', '.rb', '.pl',
  '.exe', '.bat', '.cmd', '.ps1', '.php', '.jar', '.dll', '.so',
]);

const LIFECYCLE = ['DISCOVERED', 'VALIDATED', 'REGISTERED', 'ACTIVE', 'INACTIVE', 'REJECTED'];
const VALIDATION_STATUS = ['VALIDATED', 'INVALID', 'QUARANTINED', 'UNKNOWN'];

class SkillImportError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'SkillImportError';
    this.code = code;
    this.status = status;
  }
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function loadAgentRegistry() {
  return loadJson(AGENT_REGISTRY_PATH);
}

function loadSkillRegistry() {
  return loadJson(SKILL_REGISTRY_PATH);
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

function isContained(child, root) {
  const rel = relative(root, child);
  return rel !== '' && !rel.startsWith('..') && !rel.includes(`..${sep}`) && !rel.startsWith(sep);
}

/**
 * Discover SKILL.md files under a source root.
 * Returns entries sorted by id, without executing anything.
 */
function discoverSkills(sourceRoot) {
  if (typeof sourceRoot !== 'string' || sourceRoot.length === 0) {
    throw new SkillImportError('INVALID_SOURCE_ROOT', 'A source root is required');
  }
  const root = resolve(sourceRoot);
  if (!existsSync(root)) throw new SkillImportError('SOURCE_ROOT_MISSING', `Source root not found: ${sourceRoot}`, 404);
  const skillsDir = resolve(root, 'skills');
  const searchRoot = existsSync(skillsDir) ? skillsDir : root;
  const found = [];

  let entries;
  try {
    entries = readdirSync(searchRoot, { withFileTypes: true });
  } catch (error) {
    throw new SkillImportError('SOURCE_UNREADABLE', `Cannot read source root: ${error.message}`);
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const packageDir = resolve(searchRoot, entry.name);
    const skillFile = resolve(packageDir, 'SKILL.md');
    if (!existsSync(skillFile)) continue;
    // Reject symlinked packages or symlinked SKILL.md.
    const dirStat = lstatSync(packageDir);
    const fileStat = lstatSync(skillFile);
    if (dirStat.isSymbolicLink() || fileStat.isSymbolicLink()) {
      found.push({ id: entry.name, path: skillFile, rejected: 'SYMLINK_REJECTED' });
      continue;
    }
    if (!isContained(skillFile, root)) {
      found.push({ id: entry.name, path: skillFile, rejected: 'PATH_ESCAPE' });
      continue;
    }
    found.push({ id: entry.name, path: skillFile });
  }
  return found;
}

/** Inventory a package directory: supporting files + quarantined executables. */
function inventoryPackage(packageDir) {
  const supporting = [];
  const quarantined = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (lstatSync(full).isSymbolicLink()) { quarantined.push({ file: relative(packageDir, full), reason: 'SYMLINK' }); continue; }
      if (entry.isDirectory()) { walk(full); continue; }
      if (full === resolve(packageDir, 'SKILL.md')) continue;
      if (EXECUTABLE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        quarantined.push({ file: relative(packageDir, full), reason: 'EXECUTABLE_EXTENSION' });
      } else {
        supporting.push(relative(packageDir, full));
      }
    }
  };
  try { walk(packageDir); } catch { /* package inventory is best-effort */ }
  return { supporting: supporting.sort(), quarantined };
}

/**
 * Extract + validate one skill package into a canonical record.
 * Does NOT activate it and does NOT read anything outside the package.
 */
function extractSkill(skillPath, { sourceRoot, sourceRepo = 'UNKNOWN', sourcePath = null } = {}) {
  const root = resolve(sourceRoot);
  const file = resolve(skillPath);
  if (!isContained(file, root)) throw new SkillImportError('PATH_ESCAPE', 'Skill path escaped the source root', 400);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) throw new SkillImportError('SYMLINK_REJECTED', 'Refusing to import a symlinked skill file', 400);
  if (stat.size > MAX_SKILL_BYTES) throw new SkillImportError('SKILL_TOO_LARGE', `SKILL.md exceeds ${MAX_SKILL_BYTES} bytes`, 413);

  const text = readFileSync(file, 'utf8');
  const fm = parseFrontmatter(text);
  const errors = [];
  if (!fm.present) errors.push('missing_frontmatter');
  if (!fm.data.name) errors.push('missing_name');
  if (!fm.data.description) errors.push('missing_description');
  if (fm.data.name && fm.data.name !== undefined && !/^[a-z0-9-]+$/.test(fm.data.name)) errors.push('invalid_name_format');

  const packageDir = resolve(file, '..');
  const { supporting, quarantined } = inventoryPackage(packageDir);
  const integrity = sha256(text);

  let validationStatus = errors.length === 0 ? 'VALIDATED' : 'INVALID';
  if (quarantined.length > 0 && validationStatus === 'VALIDATED') validationStatus = 'VALIDATED'; // quarantined files are excluded, not fatal

  return {
    id: fm.data.name || relative(root, packageDir).split(sep)[0] || 'UNKNOWN',
    name: fm.data.name || 'UNKNOWN',
    version: fm.data.version || '0.0.0-unversioned',
    description: fm.data.description || 'UNKNOWN',
    domain: fm.data.domain || 'UNKNOWN',
    requiredCapabilities: Array.isArray(fm.data.capabilities) ? fm.data.capabilities : (fm.data.capabilities ? [fm.data.capabilities] : []),
    dependencies: [],
    supportedAgents: [],
    requiredTools: [],
    permissionRequirements: [],
    sourceRepo,
    sourcePath: sourcePath || relative(root, file),
    license: fm.data.license || 'UNKNOWN',
    validationStatus,
    errors,
    integrity: { algorithm: 'sha256', sha256: integrity, bytes: Buffer.byteLength(text, 'utf8') },
    supportingFiles: supporting,
    quarantinedFiles: quarantined,
    lifecycle: 'DISCOVERED',
    status: validationStatus,
  };
}

/**
 * Validate a validation-stage record against the agent and skill registries.
 * Injects supportedAgents from the agent registry (agents that declare this
 * skill id) — no invented values.
 */
function attachRegistryReferences(record, { agentRegistry = loadAgentRegistry() } = {}) {
  const agents = (agentRegistry.agents || []).filter((a) => (a.skills || []).includes(record.id));
  return {
    ...record,
    supportedAgents: agents.map((a) => a.id),
    lifecycle: record.validationStatus === 'VALIDATED' ? 'VALIDATED' : 'REJECTED',
  };
}

/**
 * Import every discovered skill in a source root as a validated record array.
 * Pure read: returns records; does not write the registry or execute anything.
 */
function importSkills(sourceRoot, { sourceRepo = 'UNKNOWN', agentRegistry } = {}) {
  const root = resolve(sourceRoot);
  const discovered = discoverSkills(root);
  const records = [];
  for (const entry of discovered) {
    if (entry.rejected) {
      records.push({ id: entry.id, validationStatus: 'QUARANTINED', errors: [entry.rejected], sourcePath: relative(root, entry.path), integrity: null, lifecycle: 'REJECTED' });
      continue;
    }
    let record;
    try {
      record = extractSkill(entry.path, { sourceRoot: root, sourceRepo });
    } catch (error) {
      if (error instanceof SkillImportError) {
        records.push({ id: entry.id, validationStatus: 'INVALID', errors: [error.code], sourcePath: relative(root, entry.path), integrity: null, lifecycle: 'REJECTED' });
        continue;
      }
      throw error;
    }
    records.push(attachRegistryReferences(record, { agentRegistry }));
  }
  return records;
}

/**
 * Detect updates by comparing an incoming record to a previously registered
 * record of the same id. Never overwrites silently.
 */
function detectUpdate(previous, next) {
  if (!previous) return { change: 'NEW', previousSha256: null, nextSha256: next.integrity?.sha256 || null };
  const prevHash = previous.integrity?.sha256 ?? null;
  const nextHash = next.integrity?.sha256 ?? null;
  if (prevHash === nextHash) return { change: 'UNCHANGED', previousSha256: prevHash, nextSha256: nextHash };
  return { change: 'CHANGED', previousSha256: prevHash, nextSha256: nextHash };
}

/**
 * Activation gate. A skill may move VALIDATED -> REGISTERED -> ACTIVE only
 * with an explicit approver and a validation status of VALIDATED.
 */
function activate(record, { approver } = {}) {
  if (!approver || typeof approver !== 'string' || approver.trim().length === 0) {
    throw new SkillImportError('APPROVAL_REQUIRED', 'Activation requires an explicit approver', 403);
  }
  if (record.validationStatus !== 'VALIDATED') {
    throw new SkillImportError('NOT_VALIDATED', `Skill ${record.id} is not VALIDATED (${record.validationStatus})`, 409);
  }
  if (!LIFECYCLE.includes(record.lifecycle)) throw new SkillImportError('UNKNOWN_LIFECYCLE', `Unknown lifecycle: ${record.lifecycle}`);
  if (record.lifecycle === 'ACTIVE') return { ...record };
  if (!['DISCOVERED', 'VALIDATED', 'REGISTERED', 'INACTIVE'].includes(record.lifecycle)) {
    throw new SkillImportError('INVALID_TRANSITION', `Cannot activate a skill in lifecycle ${record.lifecycle}`, 409);
  }
  return { ...record, lifecycle: 'ACTIVE', registered: true, activatedBy: approver, activatedAt: new Date().toISOString() };
}

function deactivate(record, { approver } = {}) {
  if (!approver || typeof approver !== 'string' || approver.trim().length === 0) {
    throw new SkillImportError('APPROVAL_REQUIRED', 'Deactivation requires an explicit approver', 403);
  }
  if (record.lifecycle !== 'ACTIVE') throw new SkillImportError('INVALID_TRANSITION', `Only ACTIVE skills can be deactivated (was ${record.lifecycle})`, 409);
  return { ...record, lifecycle: 'INACTIVE', deactivatedBy: approver, deactivatedAt: new Date().toISOString() };
}

/** Access control: a skill may only be loaded by an agent it supports. */
function canAgentUseSkill(agentId, record) {
  if (!record || record.lifecycle !== 'ACTIVE' && record.lifecycle !== 'REGISTERED') return false;
  return (record.supportedAgents || []).includes(agentId);
}

module.exports = {
  SkillImportError,
  MAX_SKILL_BYTES,
  EXECUTABLE_EXTENSIONS,
  LIFECYCLE,
  VALIDATION_STATUS,
  parseFrontmatter,
  discoverSkills,
  extractSkill,
  importSkills,
  attachRegistryReferences,
  detectUpdate,
  activate,
  deactivate,
  canAgentUseSkill,
  sha256,
  isContained,
  loadAgentRegistry,
  loadSkillRegistry,
};
