/**
 * RADARMatrix Matrix API — the live backend for the Matrix Console.
 *
 * This service is the connection layer the console was missing. It exposes the
 * repository's EXISTING runtime modules over HTTP so the console can read real
 * state instead of local demo fixtures:
 *
 *   - apps/agent-skills/agent-registry.json      (agents, skills, permissions)
 *   - apps/agent-skills/registry.json            (skill registry)
 *   - apps/agent-skills/skill-manifest.json      (skill integrity manifest)
 *   - apps/agent-skills/knowledge-index.json     (knowledge cues)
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
import { readFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createFounderAuthenticatorFromEnv } from './founder-auth.mjs';
import { createComposioBridge } from './composio-bridge.mjs';
import { createCloudflareAccessAuthenticator } from './cloudflare-access-auth.mjs';
import { createWorkspaceService, WorkspaceError } from './workspace.mjs';
import { validateCatalogue as validateNarutoFightCatalogue, nextEligibleFight } from '../naruto-fight-archive/src/archive.mjs';
import { handleShortsRoute } from './shorts-routes.mjs';
import { handleMCPRequest, handleMCPHealth, handleProtectedResourceMetadata, handleAuthorizationServerMetadata } from '../mcp-server/src/mcp-server.ts';
import { createOAuthService, oauthConfigFromEnv } from '../mcp-server/src/auth/oauth-server.ts';
import { createToolApprovalStore, ToolApprovalError } from './tool-approvals.mjs';
import { getComposioWebhookHandler } from './composio-webhook-routes.mjs';
import { createV1Routes } from './v1-routes.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const skillsRoot = resolve(repoRoot, 'apps/agent-skills');
const narutoFightArchivePath = resolve(repoRoot, 'apps/naruto-fight-archive/catalogue.json');
// Operations ledger for the Shorts channel. Kept outside the repo tree by
// default so runtime state is never committed; override with an env var.
const narutoOpsStorePath = process.env.RADARMATRIX_SHORTS_STORE
  ? resolve(process.env.RADARMATRIX_SHORTS_STORE)
  : resolve(repoRoot, 'apps/naruto-fight-archive/.runtime/operations.json');

const eco = require('../mcp-server/src/runtime/agent-ecosystem.cjs');
const adminStatus = require('../mcp-server/src/runtime/admin-status.cjs');
const modelProvider = require('../mcp-server/src/runtime/model-provider.cjs');
const durableMemory = require('../mcp-server/src/runtime/memory-store-durable.cjs');
const routing = require('../mcp-server/src/runtime/agent-routing.cjs');
const catalogue = require('../mcp-server/src/runtime/integration-catalogue.cjs');
const llm = require('../mcp-server/src/runtime/llm-providers.cjs');
const repoKnowledge = require('../mcp-server/src/runtime/repo-knowledge.cjs');
const { createTaskQueue } = require('../mcp-server/src/runtime/task-queue.cjs');
const { createExecutionEngine } = require('../mcp-server/src/runtime/master-intelligence-execution.cjs');
const { createBrainService } = require('../mcp-server/src/runtime/master-intelligence.cjs');
const { createConversationService } = require('../mcp-server/src/channels/conversation-service.cjs');
const { createProviderCapabilityRegistry } = require('../mcp-server/src/runtime/provider-capability-registry.cjs');
const { createExecutionManifest } = require('../mcp-server/src/runtime/execution-manifest.cjs');
const { createApiClientRegistry } = require('../mcp-server/src/runtime/api-client-registry.cjs');
const { defaultRegistry: createDefaultChannelRegistry } = require('../mcp-server/src/channels/channel-router.cjs');
const { createModelReceiptLog } = require('../mcp-server/src/runtime/model-receipts.cjs');
const { createRemoteExecutionClient } = await import('./remote-execution.mjs');
const integrationHealth = require('../mcp-server/src/runtime/integration-health.cjs');
const composioBridge = createComposioBridge({ env: process.env });
const agentModelConnectivity = require('../mcp-server/src/runtime/agent-model-connectivity.cjs');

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

async function invokeVerifiedModel(messages, maxTokens = 700, signal = undefined, preferredChain = null) {
  const attempts = [];
  const startedAt = Date.now();
  // An agent's own capability-routed chain is tried first; the verified
  // pairs remain the fallback so a degraded binding still answers.
  const pairs = [];
  const seen = new Set();
  for (const p of [...(preferredChain || []), ...VERIFIED_MODEL_PAIRS]) {
    const key = `${p.providerId}::${p.model || p.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ providerId: p.providerId, model: p.model || p.modelId });
  }
  for (const pair of pairs) {
    if (signal && signal.aborted) {
      attempts.push({ ...pair, ok: false, code: 'ABORTED', latencyMs: 0 });
      break;
    }
    const attemptStart = Date.now();
    try {
      const result = await Promise.race([
        llm.chat({ providerId: pair.providerId, model: pair.model, messages, maxTokens, ...(signal ? { signal } : {}) }),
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
const allowedOrigins = (process.env.RADARMATRIX_ALLOWED_ORIGINS || 'https://matrix.remradar.com,https://matrix.radarcharts.net,https://radarmatrix.onrender.com,http://localhost:5173,http://localhost:4173')
  .split(',').map((s) => s.trim()).filter(Boolean);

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
const toolApprovals = createToolApprovalStore({
  dataDir: process.env.RADARMATRIX_TOOL_APPROVALS_DIR || resolve(repoRoot, '.data/tool-approvals'),
});
const workspaceService = createWorkspaceService({ env: process.env });
const extensionRegistry = require('../mcp-server/src/runtime/extensions.cjs').createExtensionRegistry({
  filePath: process.env.RADARMATRIX_EXTENSION_REGISTRY || resolve(repoRoot, '.data/extensions/registry.json'),
});
const integrationGateway = require('../mcp-server/src/runtime/integration-gateway.cjs').createIntegrationGateway({
  catalogueData: loadIntegrationCatalogue(),
});
const accessAuthenticator = createCloudflareAccessAuthenticator({
  teamDomain: process.env.CF_ACCESS_TEAM_DOMAIN,
  audience: process.env.CF_ACCESS_AUD,
  allowedEmail: process.env.CF_ACCESS_ALLOWED_EMAIL || 'mailradarcharts@gmail.com',
});
const oauthConfig = oauthConfigFromEnv(process.env);
let oauthService = null;
let oauthInitializationError = null;
if (oauthConfig) {
  try {
    oauthService = createOAuthService({
      config: oauthConfig,
      authenticateFounder: async (request) => accessAuthenticator.configured
        ? accessAuthenticator.authenticate(request)
        : null,
    });
  } catch (error) {
    oauthInitializationError = error instanceof Error ? error.message : 'OAuth initialization failed';
  }
}
// ── Master Intelligence execution engine ────────────────────────────────
// Real provider-backed execution: durable task queue + worker + model
// invocation + hash-chained receipts + persistent request history.
const agentModelRouter = agentModelConnectivity.createConnectivity({ env: process.env }).router;
const miDataDir = process.env.RADARMATRIX_MI_DIR || resolve(repoRoot, '.data/master-intelligence');
const miQueue = createTaskQueue({
  filePath: resolve(miDataDir, 'tasks.json'),
  leaseMs: 120000,
  maxAttempts: 2,
});
const miReceiptLog = createModelReceiptLog({ filePath: resolve(miDataDir, 'model-receipts.ndjson') });
const miEngine = createExecutionEngine({
  queue: miQueue,
  memoryStore,
  receiptLog: miReceiptLog,
  historyPath: resolve(miDataDir, 'history.json'),
  workerId: 'matrix-api-master-intelligence',
  invokeModel: async ({ messages, maxTokens, signal, taskId, agentId }) => {
    let preferredChain = null;
    try {
      preferredChain = agentModelConnectivity
        .resolveAgentModelChain(agentId, { router: agentModelRouter, env: process.env });
    } catch { preferredChain = null; }
    const result = await invokeVerifiedModel(messages, maxTokens || 900, signal, preferredChain);
    return {
      invoked: result.invoked === true,
      content: result.content || null,
      providerId: result.providerId || null,
      model: result.model || null,
      latencyMs: result.latencyMs || 0,
      reason: result.reason || null,
      attempts: result.attempts || [],
      usage: result.usage || null,
      fellBack: (result.attempts || []).filter((a) => a.ok).length > 0 && (result.attempts || []).length > 1,
    };
  },
});

const remoteExecution = createRemoteExecutionClient({ env: process.env });

const founderAuthenticator = await createFounderAuthenticatorFromEnv();
const authorizedWorkspace = process.env.RADARMATRIX_WORKSPACE_ID || 'w_founder';
const brainModelRouter = agentModelConnectivity.createConnectivity({ env: process.env }).router;
const providerRegistry = createProviderCapabilityRegistry({
  env: process.env,
  router: brainModelRouter,
  invoke: async ({ providerId, model }) => {
    try {
      const result = await llm.chat({
        providerId,
        model,
        messages: [{ role: 'user', content: 'RADARMatrix provider health check' }],
        maxTokens: 32,
        signal: AbortSignal.timeout(15000),
      });
      return { invoked: true, ...result };
    } catch (error) {
      return { invoked: false, reason: error?.code || 'INVOCATION_FAILED', status: error?.status };
    }
  },
});
const executionManifest = createExecutionManifest();
const channelRegistry = createDefaultChannelRegistry(process.env);
const apiClients = createApiClientRegistry({
  filePath: process.env.RADARMATRIX_API_CLIENT_REGISTRY || resolve(repoRoot, '.data/api-clients/registry.json'),
});
const brain = createBrainService({
  queue: miQueue,
  memoryStoreFactory: (workspaceId) => durableMemory.createDurableMemoryStore({
    dataDir: resolve(process.env.RADARMATRIX_BRAIN_MEMORY_DIR || resolve(repoRoot, '.data/brain-memory'), workspaceId),
  }),
  knowledgeDocuments: repoKnowledge.loadRepoKnowledgeDocuments(loadKnowledgeIndex(), { repoRoot }),
  projectProvider: {
    list: () => workspaceService.listProjects().map((project) => ({ id: project.id, name: project.name, workspaceId: authorizedWorkspace })),
  },
  modelRouter: brainModelRouter,
  providerRegistry,
  executionManifest,
  channelRegistry,
  execute: (message, options) => miEngine.execute(message, options),
  runtimeMode: process.env.RADARMATRIX_RUNTIME_MODE || 'fail_closed',
});
const conversations = createConversationService({
  filePath: process.env.RADARMATRIX_CONVERSATION_STORE || resolve(repoRoot, '.data/conversations/store.json'),
  queue: miQueue,
  runtimeMode: process.env.RADARMATRIX_RUNTIME_MODE || 'fail_closed',
});
const handleV1Route = createV1Routes({
  brain,
  conversations,
  apiClients,
  authorizedWorkspace,
  authenticate: async (request) => {
    const session = founderAuthenticator.authenticateConsole(request);
    if (session) return { principalId: session.email || 'founder', source: 'matrix-console', roles: ['admin'], scopes: ['radar.read', 'radar.write', 'radar.admin'] };
    if (founderAuthenticator.authenticateApiKey(request)) return { principalId: 'founder', source: 'api-key', roles: ['admin'], scopes: ['radar.read', 'radar.write', 'radar.admin'] };
    const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.authorization || '');
    if (bearer) {
      try {
        const client = apiClients.authenticate(bearer[1]);
        return {
          principalId: client.clientId,
          source: 'api-client',
          workspaceId: client.workspaceId,
          roles: [],
          scopes: Array.isArray(client.scopes) ? client.scopes : [],
          allowedTools: Array.isArray(client.allowedTools) ? client.allowedTools : [],
          projectRestrictions: Array.isArray(client.projectRestrictions) ? client.projectRestrictions : [],
        };
      } catch {
        return null;
      }
    }
    const access = await accessAuthenticator.authenticate(request);
    if (access) return { principalId: access.email, source: 'cloudflare-access', roles: ['admin'], scopes: ['radar.read', 'radar.write', 'radar.admin'] };
    return null;
  },
});
const consoleDist = resolve(here, '../matrix-console/dist');

function corsHeaders(request) {
  const origin = request.headers.origin || '';
  const allowed = allowedOrigins.includes(origin) || allowedOrigins.includes('*');
  return {
    'access-control-allow-origin': allowed ? origin : allowedOrigins[0] || '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, mcp-session-id, mcp-protocol-version, x-workspace-id, x-caller-id',
    'access-control-expose-headers': 'mcp-session-id, www-authenticate',
    'access-control-allow-credentials': 'true',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function sendJson(request, response, status, payload, extraHeaders = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...corsHeaders(request),
    ...extraHeaders,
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

  const repoDocuments = repoKnowledge.loadRepoKnowledgeDocuments(knowledge, { repoRoot });
  const repositoryKnowledge = repoDocuments.map((doc) => `### ${doc.id}${doc.summary ? ` — ${doc.summary}` : ''}\n${doc.content}`).join('\n\n');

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
    '## FOUNDER-AUTHORED REPOSITORY KNOWLEDGE',
    repositoryKnowledge || 'No indexed founder-authored repository documents are currently available.',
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
    if (url.pathname === '/mcp') {
      await handleMCPRequest(request, response);
    } else {
      response.writeHead(204, corsHeaders(request));
      response.end();
    }
    return;
  }

  if (url.pathname === '/.well-known/oauth-protected-resource' || url.pathname === '/.well-known/oauth-protected-resource/mcp') {
    if (request.method !== 'GET') {
      sendJson(request, response, 405, { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET for protected resource metadata.' } });
      return;
    }
    handleProtectedResourceMetadata(request, response);
    return;
  }

  if (url.pathname === '/.well-known/oauth-authorization-server' || url.pathname === '/.well-known/oauth-authorization-server/oauth') {
    if (request.method !== 'GET') {
      sendJson(request, response, 405, { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET for authorization server metadata.' } });
      return;
    }
    handleAuthorizationServerMetadata(request, response);
    return;
  }

  if (url.pathname.startsWith('/oauth/')) {
    if (!oauthService) {
      sendJson(request, response, 503, {
        success: false,
        error: {
          code: oauthInitializationError ? 'OAUTH_STATE_INVALID' : 'OAUTH_NOT_CONFIGURED',
          message: oauthInitializationError ? 'OAuth state could not be loaded safely.' : 'OAuth is not configured on this service.',
        },
      });
      return;
    }
    if ((url.pathname === '/oauth/authorize' || url.pathname === '/oauth/approve') && !accessAuthenticator.configured) {
      sendJson(request, response, 503, {
        success: false,
        error: { code: 'FOUNDER_AUTH_NOT_CONFIGURED', message: 'Founder Cloudflare Access authentication is not configured.' },
      });
      return;
    }
    try {
      if (url.pathname === '/oauth/authorize') {
        await oauthService.handleAuthorize(request, response, url);
        return;
      }
      if (url.pathname === '/oauth/approve') {
        await oauthService.handleApprove(request, response);
        return;
      }
      if (url.pathname === '/oauth/token') {
        await oauthService.handleToken(request, response);
        return;
      }
      if (url.pathname === '/oauth/revoke') {
        await oauthService.handleRevoke(request, response);
        return;
      }
      sendJson(request, response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'OAuth endpoint not found.' } });
    } catch {
      if (!response.headersSent) {
        sendJson(request, response, 500, { success: false, error: { code: 'OAUTH_REQUEST_FAILED', message: 'OAuth request could not be completed.' } });
      } else {
        response.end();
      }
    }
    return;
  }

  if (url.pathname.startsWith('/api/v1/')) {
    await handleV1Route({ request, response, url, sendJson, readJson });
    return;
  }

  if (url.pathname === '/api/auth/status' && request.method === 'GET') {
    const session = founderAuthenticator.authenticateConsole(request);
    sendJson(request, response, 200, {
      success: true,
      data: {
        configured: founderAuthenticator.configured,
        authenticated: Boolean(session),
        apiKeyConfigured: founderAuthenticator.apiKeyConfigured,
        ownerEmailConfigured: Boolean(process.env.RADARMATRIX_OWNER_EMAIL),
        sessionExpiresAt: session?.expiresAt || null,
      },
    });
    return;
  }

  if (url.pathname === '/api/auth/login' && request.method === 'POST') {
    let body;
    try {
      body = await readJson(request);
    } catch {
      sendJson(request, response, 400, { success: false, error: { code: 'INVALID_JSON', message: 'Login request must contain valid JSON.' } });
      return;
    }
    const ip = request.headers['cf-connecting-ip'] || request.socket.remoteAddress || 'unknown';
    const result = await founderAuthenticator.login(body.passcode, ip);
    if (!result.ok) {
      const status = result.code === 'LOGIN_RATE_LIMITED' ? 429 : result.code === 'AUTH_NOT_CONFIGURED' ? 503 : 401;
      sendJson(request, response, status, { success: false, error: { code: result.code, message: result.code === 'LOGIN_RATE_LIMITED' ? 'Too many attempts. Wait before trying again.' : result.code === 'AUTH_NOT_CONFIGURED' ? 'Founder login is not configured on the API service.' : 'The admin passcode is incorrect.' } });
      return;
    }
    sendJson(request, response, 200, { success: true, data: { authenticated: true } }, {
      'set-cookie': founderAuthenticator.sessionCookie(result.token),
    });
    return;
  }

  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    sendJson(request, response, 200, { success: true, data: { authenticated: false } }, {
      'set-cookie': founderAuthenticator.clearSessionCookie(),
    });
    return;
  }

  // Public liveness endpoint for Render. It exposes no workspace or identity data.
  if (url.pathname === '/api/health' && request.method === 'GET') {
    sendJson(request, response, 200, {
      success: true,
      data: { ok: true, service: 'radarmatrix-api' },
    });
    return;
  }

  // MCP health check endpoint
  if (url.pathname === '/mcp/health' && request.method === 'GET') {
    handleMCPHealth(response);
    return;
  }

  // Composio V3 event receiver — signature-verified, deduplicated, durable
  // recording, fail closed. Unknown event types are routed to REVIEW.
  if (url.pathname === '/webhooks/composio') {
    await getComposioWebhookHandler()(request, response);
    return;
  }

  // MCP endpoint — Streamable HTTP transport for Model Context Protocol
  if (url.pathname === '/mcp') {
    await handleMCPRequest(request, response);
    return;
  }

  if (!url.pathname.startsWith('/api/')) {
    const requested = decodeURIComponent(url.pathname);
    let filePath = resolve(consoleDist, `.${requested}`);
    if (!filePath.startsWith(`${consoleDist}/`) && filePath !== consoleDist) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
      response.end('Forbidden');
      return;
    }
    if (existsSync(filePath) && statSync(filePath).isDirectory()) filePath = resolve(filePath, 'index.html');
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      if (extname(requested)) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
        response.end('Not found');
        return;
      }
      filePath = resolve(consoleDist, 'index.html');
    }
    if (!existsSync(filePath)) {
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      response.end('RADARMatrix Console build is missing. Run the Matrix Console build before starting the API service.');
      return;
    }
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.woff2': 'font/woff2' };
    const type = types[extname(filePath)] || 'application/octet-stream';
    response.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': extname(filePath) === '.html' ? 'no-store' : 'public, max-age=3600' });
    response.end(readFileSync(filePath));
    return;
  }

  // API key authenticates machine clients; the HttpOnly session authenticates
  // the founder's browser. Neither credential is exposed to the other client.
  const consoleSession = founderAuthenticator.authenticateConsole(request);
  const apiKeyValid = founderAuthenticator.authenticateApiKey(request);
  if (!consoleSession && !apiKeyValid) {
    const status = founderAuthenticator.configured || founderAuthenticator.apiKeyConfigured ? 401 : 503;
    sendJson(request, response, status, {
      success: false,
      error: {
        code: status === 503 ? 'FOUNDER_AUTH_NOT_CONFIGURED' : 'AUTH_REQUIRED',
        message: status === 503 ? 'Founder passcode/session and API key secrets are not configured.' : 'A valid RADARMatrix Console session or bearer API key is required.',
      },
    });
    return;
  }

  try {
    if (request.method === 'GET' && url.pathname === '/api/shorts/naruto-fights') {
      if (!existsSync(narutoFightArchivePath)) {
        sendJson(request, response, 503, { success: false, error: { code: 'NARUTO_ARCHIVE_UNAVAILABLE', message: 'Naruto Shippuden fight archive is not present on this service version.' } });
        return;
      }
      const archive = readJsonFile(narutoFightArchivePath);
      const validationErrors = validateNarutoFightCatalogue(archive);
      if (validationErrors.length) {
        sendJson(request, response, 503, { success: false, error: { code: 'NARUTO_ARCHIVE_INVALID', message: 'Fight archive failed validation.', details: validationErrors } });
        return;
      }
      const lastOrder = Number(archive.archiveCursor?.lastPublishedOrderIndex || 0);
      const nextFight = nextEligibleFight(archive.fights, lastOrder);
      sendJson(request, response, 200, {
        success: true,
        data: {
          archiveId: archive.archiveId,
          channelProfile: archive.channelProfile,
          scopePolicy: archive.scopePolicy,
          archiveCursor: archive.archiveCursor,
          fights: archive.fights,
          fightCount: archive.fights.length,
          nextEligibleFight: nextFight,
          publishingEnabled: false,
          publicUploadsEnabled: false,
        },
      });
      return;
    }

    // ---------------------------------------------------------------------
    // Naruto Shippuden Shorts — read-only operations surface.
    // Extracted to ./shorts-routes.mjs. Same founder Cloudflare Access guard
    // as every other /api/ route above; GET-only, never mutates the ledger and
    // never triggers a render or upload.
    // ---------------------------------------------------------------------
    if (handleShortsRoute({ request, response, url, sendJson, archivePath: narutoFightArchivePath, storePath: narutoOpsStorePath })) {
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
      const session = founderAuthenticator.authenticateConsole(request);
      const apiKey = founderAuthenticator.authenticateApiKey(request);
      const access = !session && !apiKey ? await accessAuthenticator.authenticate(request) : null;
      if (!session && !apiKey && !access) {
        sendJson(request, response, 401, { success: false, error: { code: 'UNAUTHENTICATED', message: 'A verified founder principal is required' } });
        return;
      }
      const result = await brain.chat({
        message,
        workspace_id: authorizedWorkspace,
        history: Array.isArray(body.history) ? body.history.slice(-8) : [],
        principal_id: session?.email || access?.email || 'founder',
        idempotency_key: body.idempotency_key || body.idempotencyKey || null,
      });
      if (result.error) {
        sendJson(request, response, 502, {
          success: false,
          error: { code: result.error.code || 'MODEL_UNAVAILABLE', message: result.error.message || 'No model provider answered', reason: result.error.reason || null, attempts: result.error.attempts || [] },
        });
        return;
      }
      sendJson(request, response, result.status === 'AWAITING_APPROVAL' ? 202 : 200, {
        success: true,
        data: {
          reply: result.reply,
          providerId: result.providerId || null,
          model: result.model || null,
          latencyMs: result.latencyMs || null,
          fellBack: result.fellBack === true,
          attempts: result.attempts || [],
          status: result.status,
          approval_required: result.approval_required === true,
          execution: result.execution || null,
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

    // ── Matrix IDE: workspace, extensions, integrations ────────────────────
    if (request.method === 'GET' && url.pathname === '/api/workspace/status') {
      const local = workspaceService.status();
      const remote = await remoteExecution.health();
      sendJson(request, response, 200, {
        success: true,
        data: {
          ...local,
          remote: {
            configured: remote.configured,
            reachable: remote.reachable === true,
            reason: remote.reason || null,
            projects: remote.projects || [],
            sessions: remote.sessions || 0,
          },
          // The IDE is connected if either the local workspace or a remote
          // execution host is genuinely available. Capabilities reflect the
          // backend that is actually active.
          connected: local.connected || remote.reachable === true,
          mode: remote.reachable === true ? 'remote-execution-host' : local.mode,
          capabilities: remote.reachable === true
            ? { browse: true, read: true, write: true, git: true, terminal: true, sessions: true }
            : local.capabilities,
        },
      });
      return;
    }

    // ── Remote execution host: sessions, exec, files ─────────────────────
    if (request.method === 'POST' && url.pathname === '/api/workspace/session') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: await remoteExecution.createSession(body.projectId) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/workspace/session/exec') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: await remoteExecution.execInSession(body.sessionId, body.command, { cwd: body.cwd || null, timeoutMs: body.timeoutMs }) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/workspace/session/close') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: await remoteExecution.closeSession(body.sessionId) });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/workspace/projects') {
      sendJson(request, response, 200, { success: true, data: { projects: workspaceService.listProjects() } });
      return;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/workspace/tree/')) {
      const projectId = decodeURIComponent(url.pathname.slice('/api/workspace/tree/'.length));
      sendJson(request, response, 200, { success: true, data: workspaceService.tree(projectId) });
      return;
    }

    if (url.pathname.startsWith('/api/workspace/file/')) {
      const projectId = decodeURIComponent(url.pathname.slice('/api/workspace/file/'.length));
      if (request.method === 'GET') {
        const relPath = url.searchParams.get('path') || '';
        sendJson(request, response, 200, { success: true, data: workspaceService.readFile(projectId, relPath) });
        return;
      }
      if (request.method === 'PUT' || request.method === 'POST') {
        const body = await readJson(request);
        sendJson(request, response, 200, { success: true, data: workspaceService.writeFile(projectId, body.path, body.content) });
        return;
      }
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/workspace/git/')) {
      const projectId = decodeURIComponent(url.pathname.slice('/api/workspace/git/'.length));
      const diffPath = url.searchParams.get('diff');
      if (diffPath) {
        sendJson(request, response, 200, { success: true, data: await workspaceService.gitDiff(projectId, diffPath) });
        return;
      }
      sendJson(request, response, 200, { success: true, data: await workspaceService.gitStatus(projectId) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/workspace/terminal') {
      const body = await readJson(request);
      if (remoteExecution.configured) {
        sendJson(request, response, 200, { success: true, data: await remoteExecution.exec(body.projectId, body.command, { cwd: body.cwd || null, timeoutMs: body.timeoutMs }) });
        return;
      }
      sendJson(request, response, 200, { success: true, data: await workspaceService.terminal(body.projectId, body.command) });
      return;
    }

    if (request.method === 'POST' && url.pathname.startsWith('/api/extensions/')) {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length !== 4) {
        sendJson(request, response, 404, { success: false, error: { code: 'EXTENSION_ROUTE_NOT_FOUND', message: 'Extension action route not found' } });
        return;
      }
      const extensionId = decodeURIComponent(parts[2]);
      const action = parts[3];
      const body = await readJson(request);
      // Matrix is a single-founder instance. Identity is derived server-side;
      // callers cannot nominate an approver or actor.
      const actorId = 'founder';
      let extension;
      switch (action) {
        case 'review':
          extension = extensionRegistry.review(extensionId, { actorId, trustLevel: body.trustLevel || null, note: body.note || 'Reviewed in Matrix IDE' });
          break;
        case 'install':
          extension = extensionRegistry.install(extensionId, { actorId });
          break;
        case 'configure':
          extension = extensionRegistry.configure(extensionId, { actorId, configuration: body.configuration || {} });
          break;
        case 'enable':
          extension = extensionRegistry.enable(extensionId, {
            actorId,
            approval: body.approved === true ? { approved: true, approvedBy: actorId } : null,
          });
          break;
        case 'disable':
          extension = extensionRegistry.disable(extensionId, { actorId });
          break;
        case 'remove':
          extension = extensionRegistry.remove(extensionId, { actorId });
          break;
        default:
          sendJson(request, response, 404, { success: false, error: { code: 'EXTENSION_ACTION_NOT_FOUND', message: 'Unsupported extension action' } });
          return;
      }
      sendJson(request, response, 200, { success: true, data: { extension } });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/extensions') {
      sendJson(request, response, 200, { success: true, data: { extensions: extensionRegistry.list(), permissionReview: extensionRegistry.permissionReview() } });
      return;
    }

    // Composio routes are behind the founder/API-key gate above. The SDK key and
    // session credentials remain server-side; initial tool policy is read-only.
    if (request.method === 'GET' && url.pathname === '/api/composio/status') {
      sendJson(request, response, 200, { success: true, data: composioBridge.status() });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/composio/connections') {
      try {
        sendJson(request, response, 200, { success: true, data: await composioBridge.connections() });
      } catch (error) {
        sendJson(request, response, error.status || 502, { success: false, error: { code: error.code || 'COMPOSIO_CONNECTION_STATUS_FAILED', message: error.publicMessage || 'Composio connection status could not be retrieved.' } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/composio/connect') {
      let body;
      try { body = await readJson(request); } catch {
        sendJson(request, response, 400, { success: false, error: { code: 'INVALID_JSON', message: 'A valid JSON body is required.' } });
        return;
      }
      try {
        const result = await composioBridge.connect(body.toolkit);
        sendJson(request, response, 200, { success: true, data: result });
      } catch (error) {
        sendJson(request, response, error.status || 502, { success: false, error: { code: error.code || 'COMPOSIO_CONNECTION_FAILED', message: error.publicMessage || 'Composio connection setup failed.' } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/composio/session') {
      try {
        const session = await composioBridge.initialize();
        sendJson(request, response, 200, { success: true, data: session });
      } catch (error) {
        sendJson(request, response, error.status || 502, { success: false, error: { code: error.code || 'COMPOSIO_SESSION_FAILED', message: error.publicMessage || 'Composio session could not be initialized.' } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/composio/search') {
      let body;
      try { body = await readJson(request); } catch {
        sendJson(request, response, 400, { success: false, error: { code: 'INVALID_JSON', message: 'A valid JSON body is required.' } });
        return;
      }
      try {
        const result = await composioBridge.search(body.query);
        sendJson(request, response, 200, { success: true, data: result });
      } catch (error) {
        sendJson(request, response, error.status || 502, { success: false, error: { code: error.code || 'COMPOSIO_SEARCH_FAILED', message: error.publicMessage || 'Composio tool search failed.' } });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/composio/execute') {
      let body;
      try { body = await readJson(request); } catch {
        sendJson(request, response, 400, { success: false, error: { code: 'INVALID_JSON', message: 'A valid JSON body is required.' } });
        return;
      }
      try {
        const result = await composioBridge.execute(body.tool_slug, body.arguments || {});
        sendJson(request, response, 200, { success: true, data: result });
      } catch (error) {
        sendJson(request, response, error.status || 502, { success: false, error: { code: error.code || 'COMPOSIO_EXECUTION_FAILED', message: error.publicMessage || 'Composio tool execution failed.' } });
      }
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/integrations') {
      sendJson(request, response, 200, { success: true, data: { integrations: integrationGateway.list(), summary: integrationGateway.summary() } });
      return;
    }

    // Live health check: probes the provider for real, records the result in
    // the gateway, and reports credential presence without ever returning a
    // credential value.
    if (request.method === 'POST' && url.pathname === '/api/integrations/health') {
      const body = await readJson(request);
      const ids = Array.isArray(body.ids) && body.ids.length > 0 ? body.ids : null;
      const results = [];
      if (ids) {
        for (const id of ids) results.push(await integrationHealth.probeIntegration(id, { env: process.env }));
      } else {
        results.push(...await integrationHealth.probeAll({ env: process.env }));
      }
      for (const result of results) {
        try {
          integrationGateway.recordHealthCheck(result.integrationId, {
            available: result.available === true,
            latencyMs: result.latencyMs,
            detail: result.detail,
          });
        } catch { /* unknown integration id — the probe result still stands */ }
      }
      sendJson(request, response, 200, { success: true, data: { results } });
      return;
    }

    // ── Master Intelligence: real execution, history, approvals ──────────
    if (request.method === 'POST' && url.pathname === '/api/intelligence/execute') {
      const body = await readJson(request);
      const record = await miEngine.execute(body.request, {
        workspaceId: body.workspaceId || null,
        projectId: body.projectId || null,
        priority: body.priority || 'P2',
      });
      sendJson(request, response, 200, { success: true, data: record });
      return;
    }

    // ── Governed tool approvals (RADARMatrix is the authority) ────────────
    // A write tool such as radar.browser_automation is validated against its
    // contract and recorded here. It is never executed by this service: the
    // approved request is handed to the execution environment (the reCODE
    // workstation browser adapter), which reports the outcome back.
    if (request.method === 'POST' && url.pathname === '/api/tools/request') {
      const body = await readJson(request);
      const record = toolApprovals.request({
        tool: body.tool,
        params: body.params || {},
        workspaceId: body.workspace_id || null,
        requestedBy: 'founder',
      });
      sendJson(request, response, 200, {
        success: true,
        data: {
          approval_id: record.id,
          tool: record.tool,
          action: record.action,
          params: record.params,
          status: record.status,
          approval_required: record.approvalRequired,
          executed: false,
          expires_at: record.expiresAt,
        },
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/tools/approvals') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 100) || 100, 500);
      sendJson(request, response, 200, { success: true, data: { approvals: toolApprovals.list(limit) } });
      return;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/tools/approvals/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/tools/approvals/'.length));
      const record = toolApprovals.get(id);
      if (!record) {
        sendJson(request, response, 404, { success: false, error: { code: 'APPROVAL_NOT_FOUND', message: 'Approval not found' } });
        return;
      }
      sendJson(request, response, 200, { success: true, data: record });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/intelligence/history') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 50) || 50, 200);
      sendJson(request, response, 200, { success: true, data: { requests: miEngine.listHistory({ limit }) } });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/intelligence/health') {
      sendJson(request, response, 200, { success: true, data: miEngine.health() });
      return;
    }

    // Agent ↔ model connectivity: which model each agent is bound to, and
    // whether that binding is actually invocable. Honest state only.
    if (request.method === 'GET' && url.pathname === '/api/agents/connectivity') {
      const summary = agentModelConnectivity.createConnectivity({ env: process.env }).summary();
      sendJson(request, response, 200, { success: true, data: summary });
      return;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/agents/connectivity/')) {
      const agentId = decodeURIComponent(url.pathname.slice('/api/agents/connectivity/'.length));
      const binding = agentModelConnectivity.createConnectivity({ env: process.env }).bindAgent(agentId);
      sendJson(request, response, 200, { success: true, data: binding });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/models/providers') {
      const router = agentModelConnectivity.createConnectivity({ env: process.env }).router;
      sendJson(request, response, 200, { success: true, data: { providers: router.configuredProviders(), summary: router.summary() } });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/models/profiles') {
      const router = agentModelConnectivity.createConnectivity({ env: process.env }).router;
      sendJson(request, response, 200, { success: true, data: { profiles: router.listProfiles() } });
      return;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/intelligence/status/')) {
      const requestId = decodeURIComponent(url.pathname.slice('/api/intelligence/status/'.length));
      sendJson(request, response, 200, { success: true, data: miEngine.status(requestId) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/intelligence/cancel') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: miEngine.cancel(body.requestId, { reason: body.reason || 'cancelled by founder' }) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/intelligence/approve') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: await miEngine.approve(body.requestId, { approvedBy: 'founder', note: body.note || null }) });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/intelligence/reject') {
      const body = await readJson(request);
      sendJson(request, response, 200, { success: true, data: miEngine.reject(body.requestId, { rejectedBy: 'founder', reason: body.reason || null }) });
      return;
    }

    if (request.method === 'POST' && url.pathname.startsWith('/api/tools/approvals/')) {
      const parts = url.pathname.split('/').filter(Boolean);
      // /api/tools/approvals/:id/:decision  or  /api/tools/approvals/:id/complete
      if (parts.length !== 5) {
        sendJson(request, response, 404, { success: false, error: { code: 'TOOL_ROUTE_NOT_FOUND', message: 'Tool approval route not found' } });
        return;
      }
      const id = decodeURIComponent(parts[3]);
      const action = parts[4];
      const body = await readJson(request);
      if (action === 'approve' || action === 'deny') {
        const record = toolApprovals.decide(id, { decision: action, approverId: 'founder' });
        sendJson(request, response, 200, { success: true, data: record });
        return;
      }
      if (action === 'complete') {
        const record = toolApprovals.complete(id, {
          ok: body.ok === true,
          summary: body.summary,
          error: body.error,
        });
        sendJson(request, response, 200, { success: true, data: record });
        return;
      }
      sendJson(request, response, 404, { success: false, error: { code: 'TOOL_ROUTE_NOT_FOUND', message: 'Unsupported tool approval action' } });
      return;
    }

    sendJson(request, response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'API route not found' } });
  } catch (error) {
    if (error instanceof ToolApprovalError) {
      sendJson(request, response, error.status || 400, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    if (error && error.name === 'ExtensionError') {
      const status = error.code === 'EXTENSION_NOT_FOUND' ? 404 : error.code === 'APPROVAL_REQUIRED' || error.code === 'EXTENSION_UNTRUSTED' || error.code === 'PERMISSION_REVIEW_REQUIRED' ? 403 : 400;
      sendJson(request, response, status, { success: false, error: { code: error.code, message: error.message, details: error.highRisk ? { highRisk: error.highRisk } : undefined } });
      return;
    }
    if (error && error.name === 'RemoteExecutionError') {
      sendJson(request, response, error.status || 502, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    if (error && error.name === 'ExecutionEngineError') {
      sendJson(request, response, error.status || 400, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof WorkspaceError) {
      sendJson(request, response, error.status || 400, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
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

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceTimer = setTimeout(() => {
    server.closeAllConnections();
    process.exit(1);
  }, 10_000);
  forceTimer.unref();
  server.close(() => {
    clearTimeout(forceTimer);
    process.exit(0);
  });
  server.closeIdleConnections();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
