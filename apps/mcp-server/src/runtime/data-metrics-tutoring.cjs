'use strict';

/**
 * RADARMatrix Data-Metrics Tutoring Engine (master skill: continuous learning
 * loop).
 *
 * A tutoring engine that runs on a steady daily loop:
 *   OBSERVE -> SOURCE -> LEARN -> TUTOR -> MEASURE -> FEED BACK -> SEEK MORE
 *
 * It reads the existing agent registry, skill registry and workforce map (no
 * invented agents), ingests the sources the founder feeds in, eagerly derives
 * related-source queries for every gap, turns what it learned into a lesson
 * for each registered agent, and feeds the resulting metrics back into the
 * next cycle.
 *
 * Design rules (do not relax):
 *   1. DAILY AND IDEMPOTENT: a cycle is keyed by its UTC day (tutor_YYYY-MM-DD).
 *   2. NO INVENTED KNOWLEDGE: every lesson cites the source ids it came from;
 *      missing evidence is a gap, never a guess.
 *   3. FOUNDER-FED SOURCES ARE FIRST-CLASS: recorded with origin and trust.
 *   4. READ-ONLY OUTWARD: no posting, publishing, webhook registration or
 *      credential change. Fetching is done by the caller/runner, not here.
 *   5. PROPOSED AGENTS STAY PROPOSED: tutoring never promotes an agent.
 *   6. METRICS ARE REAL: computed from persisted sources, lessons and agent
 *      knowledge state.
 */

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { fetchSources } = require('./source-fetcher.cjs');

let injected = null;
function setTutoringData(data = null) { injected = data; }

function registryRoot() { return resolve(__dirname, '../../../agent-skills'); }
function loadJson(name) {
  if (injected) {
    if (name === 'agent-registry.json' && injected.agentRegistry) return injected.agentRegistry;
    if (name === 'registry.json' && injected.routingRegistry) return injected.routingRegistry;
    if (name === 'workforce-map.json' && injected.workforceMap) return injected.workforceMap;
  }
  return JSON.parse(readFileSync(resolve(registryRoot(), name), 'utf8'));
}

const TRUST_TIERS = ['FOUNDER', 'PRIMARY', 'SECONDARY', 'UNVERIFIED'];
const SOURCE_KINDS = ['url', 'document', 'note', 'dataset', 'feed'];

class TutoringError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TutoringError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** Deterministic cycle id for a UTC day. */
function cycleIdFor(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new TutoringError('INVALID_DAY', 'day must be YYYY-MM-DD (UTC)');
  }
  return `tutor_${day}`;
}

function normalizeSource(source, index = 0) {
  if (!source || typeof source !== 'object') throw new TutoringError('INVALID_SOURCE', 'source must be an object');
  const id = source.id || `src_${index + 1}`;
  const trust = TRUST_TIERS.includes(source.trust) ? source.trust : 'UNVERIFIED';
  const kind = SOURCE_KINDS.includes(source.kind) ? source.kind : 'note';
  const topics = Array.isArray(source.topics) ? source.topics.map(String) : [];
  return {
    id: String(id),
    url: typeof source.url === 'string' ? source.url : null,
    title: typeof source.title === 'string' ? source.title : null,
    kind,
    trust,
    origin: source.origin === 'founder' ? 'founder' : 'engine',
    topics,
    content: typeof source.content === 'string' ? source.content : '',
    fetchedAt: source.fetchedAt || null,
  };
}

/** Rank sources: founder-fed and higher trust first, then topic overlap. */
function rankSources(sources, wantedTopics = []) {
  const wanted = new Set(wantedTopics.map((t) => String(t).toLowerCase()));
  const trustScore = { FOUNDER: 4, PRIMARY: 3, SECONDARY: 2, UNVERIFIED: 1 };
  return [...sources].sort((a, b) => {
    const ta = trustScore[a.trust] || 0;
    const tb = trustScore[b.trust] || 0;
    if (tb !== ta) return tb - ta;
    const oa = a.topics.filter((t) => wanted.has(t.toLowerCase())).length;
    const ob = b.topics.filter((t) => wanted.has(t.toLowerCase())).length;
    if (ob !== oa) return ob - oa;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Derive the next sourcing queries from the current gaps. This is the
 * "eager to seek more and better related sources" feedback edge: every gap
 * becomes an explicit query for the next daily cycle.
 */
function deriveNextQueries({ agents, skills, sources, lessons }) {
  const queries = [];
  const covered = new Set();
  for (const lesson of lessons) for (const sid of lesson.sourceIds) covered.add(sid);
  const topicsByAgent = new Map();
  for (const agent of agents) {
    const topics = new Set();
    for (const sid of agent.skills || []) {
      const skill = skills.get(sid);
      if (skill) topics.add(skill.name || sid);
    }
    topicsByAgent.set(agent.id, [...topics]);
  }
  for (const agent of agents) {
    const lesson = lessons.find((l) => l.agentId === agent.id);
    if (!lesson || lesson.sourceIds.length === 0) {
      queries.push({
        agentId: agent.id,
        reason: 'NO_SOURCE_FOR_AGENT',
        query: `${agent.name} ${(topicsByAgent.get(agent.id) || []).join(' ')} best related sources`.trim(),
      });
    }
    for (const gap of lesson ? lesson.gaps : []) {
      queries.push({ agentId: agent.id, reason: gap.code, query: gap.query });
    }
  }
  // Related-source expansion for the best sources already held.
  for (const source of rankSources(sources).slice(0, 5)) {
    const topic = source.topics[0] || source.title || source.id;
    queries.push({ agentId: null, reason: 'RELATED_SOURCE_EXPANSION', query: `best related sources for ${topic}` });
  }
  return queries;
}

/**
 * Run one tutoring cycle (pure). Returns the cycle record; persistence is the
 * D1 adapter's job.
 */
function runTutoringCycle({
  day,
  sources = [],
  agentRegistry = loadJson('agent-registry.json'),
  routingRegistry = loadJson('registry.json'),
  workforceMap = loadJson('workforce-map.json'),
} = {}) {
  const cycleId = cycleIdFor(day);
  const agents = agentRegistry.agents || [];
  const skills = new Map((routingRegistry.skills || []).map((s) => [s.id, s]));
  const normalized = sources.map((s, i) => normalizeSource(s, i));
  const seen = new Set();
  const uniqueSources = normalized.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));

  const lessons = [];
  for (const agent of agents) {
    const requiredSkills = (agent.skills || []).filter((sid) => skills.has(sid));
    const unresolvedSkills = (agent.skills || []).filter((sid) => !skills.has(sid));
    const topics = new Set();
    for (const sid of requiredSkills) {
      const skill = skills.get(sid);
      topics.add(sid.toLowerCase());
      if (skill?.name) topics.add(skill.name.toLowerCase());
    }
    for (const r of agent.responsibilities || []) topics.add(String(r).toLowerCase());
    const matched = uniqueSources.filter((s) => {
      const hay = `${s.title || ''} ${s.content} ${s.topics.join(' ')}`.toLowerCase();
      return [...topics].some((t) => t && hay.includes(t));
    });
    const ranked = rankSources(matched, [...topics]);
    const gaps = [];
    if (unresolvedSkills.length > 0) {
      gaps.push({ code: 'UNRESOLVED_SKILL', query: `authoritative source for ${unresolvedSkills.join(', ')}`, skills: unresolvedSkills });
    }
    if (ranked.length === 0) {
      gaps.push({ code: 'NO_MATCHING_SOURCE', query: `${agent.name} ${[...topics].slice(0, 4).join(' ')} primary sources` });
    }
    const profile = (workforceMap.agentProfiles || {})[agent.id] || {};
    lessons.push({
      agentId: agent.id,
      departmentId: profile.departmentId || null,
      status: agent.status,
      skillIds: requiredSkills,
      sourceIds: ranked.map((s) => s.id),
      summary: ranked.length > 0
        ? `Tutored ${agent.name} from ${ranked.length} source(s): ${ranked.slice(0, 3).map((s) => s.title || s.id).join('; ')}`
        : `No source matched ${agent.name}; gap recorded for the next cycle`,
      gaps,
    });
  }

  const tutored = lessons.filter((l) => l.sourceIds.length > 0).length;
  const metrics = {
    day,
    cycleId,
    agentsTotal: agents.length,
    agentsTutored: tutored,
    agentsWithGaps: lessons.filter((l) => l.gaps.length > 0).length,
    coverage: agents.length > 0 ? Number((tutored / agents.length).toFixed(4)) : 0,
    sourcesTotal: uniqueSources.length,
    founderSources: uniqueSources.filter((s) => s.origin === 'founder').length,
    lessonsTotal: lessons.length,
    gapsTotal: lessons.reduce((n, l) => n + l.gaps.length, 0),
    skillsTotal: skills.size,
  };
  const nextQueries = deriveNextQueries({ agents, skills, sources: uniqueSources, lessons });

  return { cycleId, day, sources: uniqueSources, lessons, metrics, nextQueries };
}

/**
 * Fetching step: pull the content of founder-fed URL sources so the fetched
 * material is ingested as sources and used in the tutoring cycle. Non-URL
 * sources pass through unchanged. A failed fetch is reported, never turned
 * into an empty "learned" source.
 */
async function fetchFounderSources(sources = [], options = {}) {
  const passthrough = [];
  const toFetch = [];
  for (const source of sources) {
    if (source && typeof source === 'object' && typeof source.url === 'string' && source.url.trim() && (source.kind === 'url' || source.kind === undefined)) {
      toFetch.push(source);
    } else if (source && typeof source === 'object') {
      // Founder-fed non-URL sources keep their content and are marked founder-origin.
      passthrough.push({ ...source, origin: 'founder' });
    }
  }
  const results = await fetchSources(toFetch, options);
  const fetched = [];
  const failures = [];
  for (const result of results) {
    if (result.ok) fetched.push(result.source);
    else failures.push({ id: result.id, url: result.url, code: result.code, message: result.message });
  }
  return { sources: [...passthrough, ...fetched], fetched, failures };
}

module.exports = {
  setTutoringData,
  fetchFounderSources,
  TutoringError,
  TRUST_TIERS,
  SOURCE_KINDS,
  cycleIdFor,
  normalizeSource,
  rankSources,
  deriveNextQueries,
  runTutoringCycle,
};
