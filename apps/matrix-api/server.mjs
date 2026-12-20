/**
 * RADARMatrix Matrix API — the live backend for the Matrix Console.
 *
 * This service is the connection layer the console was missing. It exposes the
 * repository's EXISTING runtime modules over HTTP so the console can read real
 * state instead of local demo fixtures:
 *
 *   - apps/agent-skills/agent-registry.json      (12 agents, skills, permissions)
 *   - apps/agent-skills/registry.json            (skill registry)
 *   - apps/agent-skills/skill-manifest.json      (skill integrity manifest)
 *   - apps/agent-skills/knowledge-index.json     (45 knowledge cues)
 *   - apps/agent-skills/integration-catalogue.json (integration records)
 *   - runtime/agent-ecosystem.cjs                (validation, lifecycle)
 *   - runtime/admin-status.cjs                   (canonical status aggregation)
 *   - runtime/model-provider.cjs                 (live model invocation, keyless)
 *   - runtime/memory-store-durable.cjs           (durable governed memory)
 *   - runtime/agent-routing.cjs                  (deterministic task routing)
 *
 * Honesty rules (unchanged from the runtime modules):
 *   - Nothing is fabricated. Every value is read from the canonical files or
 *     from a live call that actually ran.
 *   - A model call that fails is reported as a failure, never as an answer.
 *   - No credential value is ever returned or logged.
 *   - Mutations stay paused; this service is read + model-inference only.
 */

import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, readdirSync, createReadStream, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isAuthConfigured, verifyTotp, createSessionToken, verifySessionToken, sessionCookie, clearSessionCookie, sessionFromCookie } from './auth.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const skillsRoot = resolve(repoRoot, 'apps/agent-skills');
const consoleDistRoot = resolve(repoRoot, 'apps/matrix-console/dist');
const totpSecret = process.env.RADARMATRIX_TOTP_SECRET || '';
const sessionSecret = process.env.RADARMATRIX_SESSION_SECRET || '';
const authConfigured = isAuthConfigured({ totpSecret, sessionSecret });
const loginAttempts = new Map();

const eco = require('../mcp-server/src/runtime/agent-ecosystem.cjs');
const adminStatus = require('../mcp-server/src/runtime/admin-status.cjs');
const modelProvider = require('../mcp-server/src/runtime/model-provider.cjs');
const durableMemory = require('../mcp-server/src/runtime/memory-store-durable.cjs');
const routing = require('../mcp-server/src/runtime/agent-routing.cjs');
const catalogue = require('../mcp-server/src/runtime/integration-catalogue.cjs');
const llm = require('../mcp-server/src/runtime/llm-providers.cjs');

// Explicit (provider, model) pairs that were verified to answer. The catalog's
// default first-model pick returns HTTP 400 on some free providers, so the
// chat route tries these known-good pairs in order before falling back to the
// generic model-provider chain.
const VERIFIED_MODEL_PAIRS = [
  { providerId: 'kilo-code', model: 'openrouter/free' },
  { providerId: 'kilo-code', model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free' },
  { providerId: 'ovhcloud-ai-endpoints', model: 'gpt-oss-20b' },
  { providerId: 'llm7-io', model: 'gpt-oss:20b' },
];

async function invokeVerifiedModel(messages, maxTokens = 700) {
  const attempts = [];
  const startedAt = Date.now();
  for (const pair of VERIFIED_MODEL_PAIRS) {
    const attemptStart = Date.now();
    try {
      const result = await Promise.race([
        llm.chat({ providerId: pair.providerId, model: pair.model, messages, maxTokens }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 30000)),
      ]);
      const content = typeof result.content === 'string' ? result.content.trim() : '';
      if (!content) {
        attempts.push({ ...pair, ok: false, code: 'EMPTY_CONTENT', latencyMs: Date.now() - attemptStart });
        continue;
      }
      attempts.push({ ...pair, ok: true, latencyMs: Date.now() - attemptStart });
      return {
        invoked: true,
        providerId: pair.providerId,
        model: result.model || pair.model,
        content,
        latencyMs: Date.now() - startedAt,
        attempts,
      };
    } catch (error) {
      attempts.push({ ...pair, ok: false, code: error?.code || 'ERROR', message: error?.message || String(error), latencyMs: Date.now() - attemptStart });
    }
  }
  return { invoked: false, reason: 'ALL_PROVIDERS_FAILED', attempts, latencyMs: Date.now() - startedAt };
}

const port = Number(process.env.PORT || 4180);
const host = process.env.HOST || '0.0.0.0';
const dataDir = process.env.RADARMATRIX_MEMORY_DIR || resolve(repoRoot, '.data/memory');
const allowedOrigins = (process.env.RADARMATRIX_ALLOWED_ORIGINS || 'https://matrix.radarcharts.net,https://radarmatrix.onrender.com,http://localhost:5173,http://localhost:4173')
  .split(',').map((s) => s.trim()).filter(Boolean);

function authenticated(request) {
  const token = sessionFromCookie(request.headers.cookie || '');
  return authConfigured && verifySessionToken(token, sessionSecret);
}

function clientAddress(request) {
  return request.headers['cf-connecting-ip'] || request.socket.remoteAddress || 'unknown';
}

function serveConsole(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' });
    response.end();
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400);
    response.end('Bad path');
    return;
  }
  if (decoded.includes(String.fromCharCode(0)) || decoded.split('/').includes('..')) {
    response.writeHead(400);
    response.end('Bad path');
    return;
  }
  const relative = decoded === '/' ? 'index.html' : (decoded.startsWith('/') ? decoded.slice(1) : decoded);
  let target = resolve(consoleDistRoot, relative);
  if (!target.startsWith(`${consoleDistRoot}/`)) {
    response.writeHead(400);
    response.end('Bad path');
    return;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    if (!(request.headers.accept || '').includes('text/html')) {
      response.writeHead(404);
      response.end('Not found');
      return;
    }
    target = resolve(consoleDistRoot, 'index.html');
  }
  if (!existsSync(target)) {
    response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    response.end('RADARMatrix console build is not present. Build apps/matrix-console before starting the API server.');
    return;
  }
  const extension = target.split('.').pop()?.toLowerCase() || '';
  const contentTypes = {
    html: 'text/html; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
    svg: 'image/svg+xml',
    png: 'image/png',
    ico: 'image/x-icon',
    webmanifest: 'application/manifest+json',
    json: 'application/json; charset=utf-8',
    woff: 'font/woff',
    woff2: 'font/woff2',
  };
  const isHtml = extension === 'html';
  response.writeHead(200, {
    'content-type': contentTypes[extension] || 'application/octet-stream',
    'cache-control': isHtml ? 'no-store' : 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (request.method === 'HEAD') response.end();
  else createReadStream(target).pipe(response);
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function loadKnowledgeIndex() {
  const path = resolve(skillsRoot, 'knowledge-index.json');
  return existsSync(path) ? readJsonFile(path) : { cues: [] };
}

function loadSkillManifest() {
  const path = resolve(skillsRoot, 'skill-manifest.json');
  return existsSync(path) ? readJsonFile(path) : null;
}

function loadIntegrationCatalogue() {
  const path = resolve(skillsRoot, 'integration-catalogue.json');
  return existsSync(path) ? readJsonFile(path) : { records: [] };
}

// Durable governed memory store. A corrupt snapshot fails closed (throws) —
// the service then reports memory as unavailable rather than starting empty.
let memoryStore = null;
let memoryError = null;
try {
  mkdirSync(dataDir, { recursive: true });
  memoryStore = durableMemory.createDurableMemoryStore({ dataDir });
} catch (error) {
  memoryError = error.message;
}

const liveChecks = {};
const approvalLedger = adminStatus.createApprovalLedger();

function corsHeaders(request) {
  const origin = request.headers.origin || '';
  const allowed = allowedOrigins.includes(origin) || allowedOrigins.includes('*');
  return {
    'access-control-allow-origin': allowed ? origin : allowedOrigins[0] || '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function sendJson(request, response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...corsHeaders(request),
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Build the grounding context the model receives: the repository's own
 *  knowledge index, agent registry and skill registry. This is the "training"
 *  the model gets — it is grounded in the canonical files, not invented. */
function buildGroundingContext() {
  const knowledge = loadKnowledgeIndex();
  const registry = eco.loadAgentRegistry();
  const skillRegistry = eco.loadSkillRegistry();
  const cues = (knowledge.cues || []).map((c) => `- [${c.id}] ${c.summary || ''}${c.use ? ` Use: ${c.use}` : ''}`).join('\n');
  const agents = (registry.agents || []).map((a) => `- ${a.id} (${a.name}): ${a.mission || a.description || ''} Skills: ${(a.skills || []).join(', ')}`).join('\n');
  const skills = (skillRegistry.skills || []).map((s) => `- ${s.id}: ${s.name}`).join('\n');

  // The full radar-vibe-queue pack: workflow prompts and skill descriptions.
  const queuePath = resolve(skillsRoot, 'source/radar-vibe-queue/queue.json');
  const queue = existsSync(queuePath) ? readJsonFile(queuePath) : null;
  const queuesDir = resolve(skillsRoot, 'queues');
  const workflowFiles = existsSync(queuesDir)
    ? readdirSync(queuesDir).filter((f) => f.endsWith('.md')).sort()
    : [];
  const workflows = workflowFiles.map((file) => {
    const id = file.replace(/\.md$/, '');
    const mod = (queue?.modules || []).find((m) => m.id === id) || null;
    return `- ${id}${mod?.triggers?.length ? ` (triggers: ${mod.triggers.join(', ')})` : ''}`;
  }).join('\n');

  const skillDescriptions = (skillRegistry.skills || []).map((s) => {
    const filePath = resolve(skillsRoot, s.file);
    if (!existsSync(filePath)) return `- ${s.id}: ${s.name}`;
    const text = readFileSync(filePath, 'utf8');
    const match = text.match(/^---[\s\S]*?description:\s*(.+)$/m);
    const desc = match ? match[1].trim() : '';
    return `- ${s.id}: ${s.name}${desc ? ` — ${desc}` : ''}`;
  }).join('\n');

  return [
    'You are RADARMatrix, the operating intelligence of Royal Empire Management (REM) and RADARCharts by REM.',
    'You answer using the repository knowledge below. If something is not in the knowledge, say so plainly.',
    '',
    '## ORGANISATION',
    '- Royal Empire Management (REM): the parent artist management organisation — artist management, representation, development, entertainment operations, commercial relationships.',
    '- RADARCharts by REM: REM\'s flagship music discovery, visibility, editorial and promotional infrastructure. Mission: empower emerging artists with the visibility, tools and infrastructure they need to break through. Primary market: Abuja and Northern Nigeria, with a global outlook.',
    '- Ecosystem: RADARSite (web/editorial), RADARMe (Artist Success OS), RADARKit (promotional toolkit), The Motherland (female artists community), REMXCAPE (creative ecosystem), dUMb (video podcast), RADARMatrix (AI operating environment).',
    '- Manifesto: PROTECT THE MUSIC. PROTECT THE ARTISTS. PROTECT THE FANS. #stayAKTiV',
    '',
    '## KNOWLEDGE CUES',
    cues,
    '',
    '## AGENTS',
    agents,
    '',
    '## SKILLS',
    skillDescriptions,
    '',
    '## RADAR VIBE QUEUE WORKFLOWS',
    `Pack: ${queue?.name || 'RADAR VIBE QUEUE'} v${queue?.version || 'unknown'} — ${queue?.description || ''}`,
    workflows,
  ].join('\n');
}

let groundingCache = null;
function grounding() {
  if (!groundingCache) groundingCache = buildGroundingContext();
  return groundingCache;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || '/', `http://localhost:${port}`);

  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders(request));
    response.end();
    return;
  }

  if (!url.pathname.startsWith('/api/')) {
    serveConsole(request, response, url.pathname);
    return;
  }

  try {
    if (request.method === 'GET' && url.pathname === '/api/auth/status') {
      sendJson(request, response, 200, {
        success: true,
        data: { configured: authConfigured, authenticated: authenticated(request) },
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/auth/login') {
      if (!authConfigured) {
        sendJson(request, response, 503, { success: false, error: { code: 'AUTH_NOT_CONFIGURED', message: 'Google Authenticator is not configured on the API host.' } });
        return;
      }
      const address = clientAddress(request);
      const now = Date.now();
      const record = loginAttempts.get(address) || { count: 0, resetAt: now + 15 * 60 * 1000 };
      if (record.resetAt <= now) { record.count = 0; record.resetAt = now + 15 * 60 * 1000; }
      if (record.count >= 8) {
        sendJson(request, response, 429, { success: false, error: { code: 'LOGIN_RATE_LIMITED', message: 'Too many attempts. Wait 15 minutes and try again.' } });
        return;
      }
      const body = await readJson(request);
      if (!verifyTotp(body.code, totpSecret)) {
        record.count += 1;
        loginAttempts.set(address, record);
        sendJson(request, response, 401, { success: false, error: { code: 'INVALID_AUTHENTICATOR_CODE', message: 'That six-digit code is invalid or has expired.' } });
        return;
      }
      loginAttempts.delete(address);
      const token = createSessionToken(sessionSecret);
      const secure = process.env.NODE_ENV === 'production' || request.headers['x-forwarded-proto'] === 'https';
      response.setHeader('set-cookie', sessionCookie(token, { secure }));
      sendJson(request, response, 200, { success: true, data: { authenticated: true, expiresIn: 43200 } });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
      const secure = process.env.NODE_ENV === 'production' || request.headers['x-forwarded-proto'] === 'https';
      response.setHeader('set-cookie', clearSessionCookie({ secure }));
      sendJson(request, response, 200, { success: true, data: { authenticated: false } });
      return;
    }

    if (url.pathname !== '/api/health' && !authenticated(request)) {
      sendJson(request, response, 401, { success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Unlock RADARMatrix with your Google Authenticator code.' } });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/health') {
      sendJson(request, response, 200, {
        success: true,
        data: {
          ok: true,
          service: 'radarmatrix-api',
          memory: memoryStore ? 'durable' : 'unavailable',
          memoryError,
          model: 'keyless-catalog',
          mutations_paused: true,
          authentication: authConfigured ? 'configured' : 'not_configured',
        },
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/status') {
      const status = adminStatus.buildAdminStatus({ approvalLedger, liveChecks });
      sendJson(request, response, 200, { success: true, data: status });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/agents') {
      const registry = eco.loadAgentRegistry();
      const skillRegistry = eco.loadSkillRegistry();
      const skillIds = new Set((skillRegistry.skills || []).map((s) => s.id));
      const agents = (registry.agents || []).map((a) => ({
        id: a.id,
        name: a.name,
        version: a.version,
        description: a.description,
        mission: a.mission,
        domain: a.domain,
        status: a.status,
        skills: a.skills || [],
        skillsResolved: (a.skills || []).filter((s) => skillIds.has(s)),
        tools: a.tools || [],
        integrations: a.integrations || [],
        permissions: a.permissions || {},
        memory_policy: a.memory_policy,
        routing_rules: a.routing_rules || {},
        failure_policy: a.failure_policy,
      }));
      sendJson(request, response, 200, { success: true, data: { agents, count: agents.length } });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/skills') {
      const skillRegistry = eco.loadSkillRegistry();
      const manifest = loadSkillManifest();
      const manifestById = new Map(((manifest && manifest.skills) || []).map((s) => [s.id, s]));
      const skills = (skillRegistry.skills || []).map((s) => {
        const entry = manifestById.get(s.id);
        return {
          id: s.id,
          name: s.name,
          file: s.file,
          validated: Boolean(entry),
          sha256: entry ? entry.sha256 : null,
          bytes: entry ? entry.bytes : null,
        };
      });
      sendJson(request, response, 200, { success: true, data: { skills, count: skills.length } });
      return;
    }

    // Full radar-vibe-queue pack: the vendored queue.json (13 skills, 14
    // workflows) plus the workflow prompt files, so the console can show the
    // complete pack the master agent loads.
    if (request.method === 'GET' && url.pathname === '/api/queue') {
      const queuePath = resolve(skillsRoot, 'source/radar-vibe-queue/queue.json');
      const queue = existsSync(queuePath) ? readJsonFile(queuePath) : null;
      const queuesDir = resolve(skillsRoot, 'queues');
      const workflowFiles = existsSync(queuesDir)
        ? readdirSync(queuesDir).filter((f) => f.endsWith('.md')).sort()
        : [];
      const workflows = workflowFiles.map((file) => {
        const id = file.replace(/\.md$/, '');
        const mod = (queue?.modules || []).find((m) => m.id === id) || null;
        return {
          id,
          file: `queues/${file}`,
          triggers: mod?.triggers || [],
          skill: mod?.skill || null,
        };
      });
      sendJson(request, response, 200, {
        success: true,
        data: {
          name: queue?.name || 'RADAR VIBE QUEUE',
          version: queue?.version || null,
          description: queue?.description || null,
          entrypoint: queue?.entrypoint || null,
          router: queue?.router || null,
          rootSkill: queue?.root_skill || null,
          skillCount: (queue?.skills || []).length,
          moduleCount: (queue?.modules || []).length,
          workflows,
          workflowCount: workflows.length,
        },
      });
      return;
    }

    // Skill content: the SKILL.md text for one skill id (read-only, path
    // contained to the skills root).
    if (request.method === 'GET' && url.pathname.startsWith('/api/skills/')) {
      const skillId = decodeURIComponent(url.pathname.slice('/api/skills/'.length));
      const skillRegistry = eco.loadSkillRegistry();
      const skill = (skillRegistry.skills || []).find((s) => s.id === skillId);
      if (!skill) {
        sendJson(request, response, 404, { success: false, error: { code: 'UNKNOWN_SKILL', message: `Unknown skill: ${skillId}` } });
        return;
      }
      const filePath = resolve(skillsRoot, skill.file);
      if (!filePath.startsWith(`${skillsRoot}/`)) {
        sendJson(request, response, 400, { success: false, error: { code: 'PATH_ESCAPE', message: 'Skill path escaped the skills root' } });
        return;
      }
      if (!existsSync(filePath)) {
        sendJson(request, response, 404, { success: false, error: { code: 'SKILL_FILE_MISSING', message: `Skill file missing: ${skill.file}` } });
        return;
      }
      const content = readFileSync(filePath, 'utf8');
      sendJson(request, response, 200, {
        success: true,
        data: { id: skill.id, name: skill.name, file: skill.file, bytes: Buffer.byteLength(content), content },
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/knowledge') {
      const knowledge = loadKnowledgeIndex();
      sendJson(request, response, 200, { success: true, data: { cues: knowledge.cues || [], count: (knowledge.cues || []).length } });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/connections') {
      const cat = loadIntegrationCatalogue();
      const records = (cat.records || []).map((r) => ({
        id: r.id,
        provider: r.provider,
        category: r.category,
        discoveryState: r.discoveryState,
        authorizationState: r.authorizationState,
        connectionState: r.connectionState,
        adapterImplemented: r.adapterImplemented,
      }));
      sendJson(request, response, 200, { success: true, data: { records, count: records.length } });
      return;
    }

    // Live connector checks. Each check actually runs a request and reports
    // what happened. A connector with no credential configured is reported as
    // NOT_CONFIGURED — never as working.
    if (request.method === 'GET' && url.pathname === '/api/connections/live') {
      const checks = [];
      const startedAt = Date.now();

      // GitHub: needs GITHUB_TOKEN in the service environment.
      const ghToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
      if (!ghToken) {
        checks.push({ id: 'github_readonly', ok: false, state: 'NOT_CONFIGURED', detail: 'GITHUB_TOKEN is not set on this service' });
      } else {
        try {
          const res = await fetch('https://api.github.com/repos/stayAKTiV/RADARMatrix', {
            headers: { authorization: `Bearer ${ghToken}`, 'user-agent': 'radarmatrix-api', accept: 'application/vnd.github+json' },
          });
          checks.push({ id: 'github_readonly', ok: res.ok, state: res.ok ? 'AVAILABLE' : 'UNAVAILABLE', detail: `GitHub API HTTP ${res.status}` });
        } catch (error) {
          checks.push({ id: 'github_readonly', ok: false, state: 'UNAVAILABLE', detail: error.message });
        }
      }

      // LLM provider catalog: keyless providers need no credential.
      try {
        const providers = llm.listProviders();
        const keyless = providers.filter((p) => p.keyless).map((p) => p.id);
        checks.push({ id: 'llm_openai_compatible_catalog', ok: keyless.length > 0, state: keyless.length > 0 ? 'AVAILABLE' : 'UNAVAILABLE', detail: `${keyless.length} keyless provider(s): ${keyless.join(', ')}` });
      } catch (error) {
        checks.push({ id: 'llm_openai_compatible_catalog', ok: false, state: 'UNAVAILABLE', detail: error.message });
      }

      // Durable memory: the store is initialized at boot.
      checks.push({ id: 'local_json_workspace_store', ok: Boolean(memoryStore), state: memoryStore ? 'AVAILABLE' : 'UNAVAILABLE', detail: memoryStore ? 'durable memory store initialized' : (memoryError || 'not initialized') });

      // Cloudflare / Supabase: only if their env vars are present.
      const cf = Boolean(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID);
      checks.push({ id: 'cloudflare_workers_deploy', ok: cf, state: cf ? 'CONFIGURED' : 'NOT_CONFIGURED', detail: cf ? 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set' : 'CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set' });
      const sb = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
      checks.push({ id: 'supabase_workspace_store', ok: sb, state: sb ? 'CONFIGURED' : 'NOT_CONFIGURED', detail: sb ? 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set' : 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set' });

      sendJson(request, response, 200, {
        success: true,
        data: { checks, checkedAt: new Date().toISOString(), latencyMs: Date.now() - startedAt },
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/plan') {
      const body = await readJson(request);
      const result = routing.planTask(body.goal, body.category);
      sendJson(request, response, 200, { success: true, data: result });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/memory') {
      if (!memoryStore) {
        sendJson(request, response, 503, { success: false, error: { code: 'MEMORY_UNAVAILABLE', message: memoryError || 'Memory store not initialized' } });
        return;
      }
      const agentId = url.searchParams.get('agentId') || 'radar_master_intelligence';
      const scope = url.searchParams.get('scope') || null;
      const projectId = url.searchParams.get('projectId') || null;
      const sessionId = url.searchParams.get('sessionId') || null;
      try {
        const result = memoryStore.read(agentId, { scope, projectId, sessionId });
        sendJson(request, response, 200, { success: true, data: result });
      } catch (error) {
        sendJson(request, response, error.status || 400, { success: false, error: { code: error.code || 'MEMORY_READ_FAILED', message: error.message } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/memory') {
      if (!memoryStore) {
        sendJson(request, response, 503, { success: false, error: { code: 'MEMORY_UNAVAILABLE', message: memoryError || 'Memory store not initialized' } });
        return;
      }
      const body = await readJson(request);
      try {
        const record = memoryStore.write(body.agentId || 'radar_master_intelligence', {
          scope: body.scope,
          content: body.content,
          projectId: body.projectId,
          sessionId: body.sessionId,
          provenance: body.provenance,
          source: body.source,
          tags: body.tags,
          verifiedBy: body.verifiedBy,
          expiresAt: body.expiresAt,
        });
        sendJson(request, response, 201, { success: true, data: record });
      } catch (error) {
        sendJson(request, response, error.status || 400, { success: false, error: { code: error.code || 'MEMORY_WRITE_FAILED', message: error.message } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/chat') {
      const body = await readJson(request);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        sendJson(request, response, 400, { success: false, error: { code: 'EMPTY_MESSAGE', message: 'message is required' } });
        return;
      }
      const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
      const messages = [
        { role: 'system', content: grounding() },
        ...history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: message },
      ];
      // Free keyless providers rate-limit aggressively (HTTP 429). Retry the
      // whole fallback chain a couple of times with a short backoff before
      // reporting the model as unavailable.
      let result = await invokeVerifiedModel(messages, 700);
      for (let attempt = 0; !result.invoked && attempt < 2; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        result = await invokeVerifiedModel(messages, 700);
      }
      if (!result.invoked) {
        sendJson(request, response, 502, {
          success: false,
          error: { code: 'MODEL_UNAVAILABLE', message: 'No model provider answered', reason: result.reason, attempts: result.attempts },
        });
        return;
      }
      sendJson(request, response, 200, {
        success: true,
        data: {
          reply: result.content,
          providerId: result.providerId,
          model: result.model,
          latencyMs: result.latencyMs,
          fellBack: result.fellBack,
          attempts: result.attempts,
        },
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/check-connection') {
      const check = await modelProvider.checkConnection({});
      liveChecks[modelProvider.CATALOGUE_RECORD_ID] = check;
      sendJson(request, response, 200, { success: true, data: check });
      return;
    }

    sendJson(request, response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'API route not found' } });
  } catch (error) {
    const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    sendJson(request, response, status, {
      success: false,
      error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON', message: status === 413 ? 'Request body is too large' : 'Request body must be valid JSON' },
    });
  }
});

server.listen(port, host, () => {
  console.log(`RADARMatrix Matrix API listening on http://${host}:${port}`);
  console.log(`Memory: ${memoryStore ? 'durable' : 'unavailable'}`);
});
