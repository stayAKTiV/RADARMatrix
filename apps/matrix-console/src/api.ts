/**
 * Matrix Console API client.
 *
 * Talks to the RADARMatrix Matrix API (apps/matrix-api/server.mjs), which
 * exposes the repository's canonical agent registry, skill registry, knowledge
 * index, integration catalogue, durable memory and a live model provider.
 *
 * The base URL is set at build time via VITE_API_BASE. When it is absent the
 * console falls back to same-origin `/api` (useful behind a reverse proxy).
 */

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') || '';

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; reason?: string };
}

async function request<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) {
      return { ok: false, error: payload?.error || { code: `HTTP_${response.status}`, message: 'Request failed' } };
    }
    return { ok: true, data: payload.data as T };
  } catch (error) {
    return { ok: false, error: { code: 'NETWORK_ERROR', message: error instanceof Error ? error.message : 'Network error' } };
  }
}

export interface ApiAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  mission: string;
  domain: string;
  status: string;
  skills: string[];
  skillsResolved: string[];
  tools: string[];
  integrations: string[];
  permissions: { prepare?: string[]; execute?: string[] };
  memory_policy: string;
  failure_policy: string;
}

export interface ApiSkill {
  id: string;
  name: string;
  file: string;
  validated: boolean;
  sha256: string | null;
  bytes: number | null;
}

export interface ApiCue {
  id: string;
  type: string;
  summary?: string;
  use?: string;
  tags?: string[];
  version?: string;
}

export interface ApiComposioStatus { configured: boolean; sessionReady: boolean; userId: string; toolkits: string[]; accessMode: 'read_only'; allowedTags: string[]; transport: 'native_sdk' }
export interface ApiComposioToolkit { slug: string; name: string; connected: boolean; accountStatus: string | null }

export interface ApiConnection {
  id: string;
  provider: string;
  category: string;
  discoveryState: string;
  authorizationState: string;
  connectionState: string;
  adapterImplemented: boolean;
}

export interface ApiHealth {
  ok: boolean;
  service: string;
  memory: string;
  model: string;
  mutations_paused: boolean;
}

export interface ApiChatReply {
  reply: string;
  providerId: string;
  model: string;
  latencyMs: number;
  fellBack: boolean;
}

export interface ApiPlan {
  status: string;
  selectedCategory: string;
  coordinator: { id: string; name: string };
  assignments: { sequence: number; agent: { id: string; name: string; role?: string }; category: string; rationale: string; skillIds: string[] }[];
}

export interface ApiQueueWorkflow {
  id: string;
  file: string;
  triggers: string[];
  skill: string | null;
}

export interface ApiQueue {
  name: string;
  version: string | null;
  description: string | null;
  entrypoint: string | null;
  router: string | null;
  rootSkill: string | null;
  skillCount: number;
  moduleCount: number;
  workflows: ApiQueueWorkflow[];
  workflowCount: number;
}

export interface ApiSkillContent {
  id: string;
  name: string;
  file: string;
  bytes: number;
  content: string;
}

export interface ApiLiveCheck {
  id: string;
  ok: boolean;
  state: string;
  detail: string;
}

export interface ApiAuthStatus { configured: boolean; authenticated: boolean; apiKeyConfigured: boolean; ownerEmailConfigured: boolean; sessionExpiresAt: number | null }

/** One entry in the chronological Naruto fight queue. */
export interface ApiShortsQueueEntry {
  id: string;
  canonicalOrderIndex: number;
  episodeStart: number;
  episodeEnd: number;
  arc: string;
  fightLabel: string;
  canonClassification: string;
  verificationStatus: string;
  rightsStatus: string;
  state: string;
  attempts: number;
  blockReason: string | null;
  publishedVideoId: string | null;
}

/** GET /api/shorts/ops — the operational dashboard payload. */
export interface ApiShortsOps {
  channel: {
    id: string;
    series: string;
    status: string;
    timezone: string;
    publishingEnabled: boolean;
    publicUploadsEnabled: boolean;
  };
  youtube: {
    connectionStatus: string;
    channelId: string | null;
    channelTitle: string | null;
    channelUrl: string | null;
    handle: string | null;
    subscribers: number | null;
    publicVideos: number | null;
    totalViews: number | null;
    identityVerified: boolean;
    identityVerifiedAt: string | null;
    identityVerifiedBy: string | null;
    identitySource: string | null;
    uploadScopeVerified: boolean;
    scopesVerified: boolean;
    scopes: string[] | null;
    scopesVerifiedAt: string | null;
  };
  schedule: { timezone: string; slots: string[]; dailyTarget: number; dailyMaximum: number };
  today: { lagosDate: string; lagosTime: string; publishedToday: number };
  current: {
    fightId: string;
    episode: number;
    arc: string;
    fightLabel: string;
    caption: string;
    canonClassification: string;
    verificationStatus: string;
    rightsStatus: string;
  } | null;
  queue: {
    total: number;
    ready: number;
    published: number;
    blocked: number;
    awaitingApproval: number;
    next: ApiShortsQueueEntry | null;
    blocker: ApiShortsQueueEntry | null;
    entries: ApiShortsQueueEntry[];
  };
  rights: { posture: Record<string, number>; clearedCount: number; total: number };
  ledger: {
    cursor: { lastPublishedOrderIndex: number; lastPublishedFightId?: string | null };
    counters: Record<string, number>;
    jobCounts: Record<string, number>;
    publishedCount: number;
    failedCount: number;
    awaitingApproval: number;
    updatedAt: string | null;
  };
}

export interface ApiShortsPublish {
  fightId: string;
  status: string;
  videoId?: string;
  url?: string;
  privacyStatus?: string;
  uploadStatus?: string;
  localDate?: string;
  slot?: string;
  publishedAt?: string;
  error?: string;
}

export interface ApiShortsPublishes {
  count: number;
  published: number;
  failed: number;
  publishes: ApiShortsPublish[];
}

export interface ApiShortsAnalytics {
  collected: boolean;
  videoCount: number;
  totals: { views: number; likes: number; comments: number; shares: number };
  videos: { videoId: string; latest: { metrics?: Record<string, number> } | null; samples: number }[];
}

export interface ApiRuntimeEvent {
  seq: number;
  at: string;
  type: string;
  [key: string]: unknown;
}

export interface ApiRuntimeArtifactRef {
  artifact_id: string;
  name: string;
  kind: string;
  bytes: number | null;
  sha256: string | null;
  created_at: string;
}

export interface ApiRuntimeCheck { check: string; passed: boolean; detail?: string | null }

export interface ApiRuntimeVerification {
  passed: boolean;
  checks: ApiRuntimeCheck[];
  verifiedBy?: string;
  verifiedAt?: string;
  outputTrust?: string;
  providerReceiptId?: string;
}

export interface ApiRuntimeReceipt {
  receipt_id?: string;
  adapter?: string;
  adapterVersion?: string;
  agent_executed?: string;
  ok?: boolean;
  latency_ms?: number;
  provider_event_count?: number;
  output_type?: string;
  error_code?: string | null;
  error_message?: string | null;
  files_changed?: { path: string; status: string }[];
}

export interface ApiRuntimeTask {
  contract_version: number;
  task_id: string;
  workspace_id: string;
  agent_id: string;
  execution_provider: string;
  task_description: string;
  context_reference: { kind: string; value: unknown };
  permission_scope: string;
  approval_state: string;
  execution_status: string;
  event_sequence: ApiRuntimeEvent[];
  artifact_references: ApiRuntimeArtifactRef[];
  verification_result: (ApiRuntimeVerification & { receipt?: ApiRuntimeReceipt }) | null;
  lifecycle_log?: { at: string; event: string; [key: string]: unknown }[];
  failure?: { message: string; at: string | null } | null;
  created_at: string;
  updated_at: string;
}

export interface ApiRuntimeStatus {
  bridgeVersion: string;
  contractVersion: number;
  adapter: {
    adapter: string;
    adapterVersion: string;
    provider: string;
    interface: string;
    configured: boolean;
    sdkInstalled: boolean;
    sdkVersion: string | null;
    agent: string;
    reason: string | null;
    sdkLoadError: string | null;
  };
  queue: { total: number; byStatus: Record<string, number> };
  capabilities: Record<string, unknown>;
}

export interface ApiRuntimeArtifact {
  task_id: string;
  name: string;
  bytes: number;
  content: string;
}

export const api = {
  authStatus: () => request<ApiAuthStatus>('/api/auth/status'),
  login: (passcode: string) => request<{ authenticated: boolean }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ passcode }) }),
  logout: () => request<{ authenticated: boolean }>('/api/auth/logout', { method: 'POST' }),
  health: () => request<ApiHealth>('/api/health'),
  agents: () => request<{ agents: ApiAgent[]; count: number }>('/api/agents'),
  skills: () => request<{ skills: ApiSkill[]; count: number }>('/api/skills'),
  skillContent: (id: string) => request<ApiSkillContent>(`/api/skills/${encodeURIComponent(id)}`),
  queue: () => request<ApiQueue>('/api/queue'),
  knowledge: () => request<{ cues: ApiCue[]; count: number }>('/api/knowledge'),
  connections: () => request<{ records: ApiConnection[]; count: number }>('/api/connections'),
  composioStatus: () => request<ApiComposioStatus>('/api/composio/status'),
  composioInitialize: () => request<{ initialized: boolean; createdAt: string; toolkits: string[]; accessMode: 'read_only'; sessionMode: 'native_sdk' }>('/api/composio/session', { method: 'POST' }),
  composioConnections: () => request<{ toolkits: ApiComposioToolkit[] }>('/api/composio/connections'),
  composioConnect: (toolkit: string) => request<{ toolkit: string; redirectUrl: string }>('/api/composio/connect', { method: 'POST', body: JSON.stringify({ toolkit }) }),
  liveConnections: () => request<{ checks: ApiLiveCheck[]; checkedAt: string; latencyMs: number }>('/api/connections/live'),
  chat: (message: string, history: { role: string; content: string }[]) =>
    request<ApiChatReply>('/api/chat', { method: 'POST', body: JSON.stringify({ message, history }) }),
  plan: (goal: string) => request<ApiPlan>('/api/plan', { method: 'POST', body: JSON.stringify({ goal }) }),
  runtimeStatus: () => request<ApiRuntimeStatus>('/api/runtime/status'),
  runtimeTasks: () => request<{ tasks: ApiRuntimeTask[] }>('/api/runtime/tasks'),
  runtimeTask: (id: string) => request<{ task: ApiRuntimeTask }>(`/api/runtime/tasks/${encodeURIComponent(id)}`),
  runtimeArtifact: (id: string, name: string) => request<ApiRuntimeArtifact>(`/api/runtime/tasks/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(name)}`),
  submitRuntimeTask: (payload: {
    workspace_id: string;
    agent_id: string;
    task_description: string;
    context_reference?: string;
    permission_scope?: string;
    idempotency_key?: string;
  }) => request<{ task: ApiRuntimeTask; duplicate: boolean }>('/api/runtime/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  runtimeTaskAction: (id: string, action: 'approve' | 'reject' | 'cancel' | 'retry' | 'run') =>
    request<{ task?: ApiRuntimeTask }>(`/api/runtime/tasks/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: '{}' }),
  memory: (agentId: string) => request<{ records: unknown[] }>(`/api/memory?agentId=${encodeURIComponent(agentId)}`),
  shortsOps: () => request<ApiShortsOps>('/api/shorts/ops'),
  shortsPublishes: () => request<ApiShortsPublishes>('/api/shorts/publishes'),
  shortsAnalytics: () => request<ApiShortsAnalytics>('/api/shorts/analytics'),
};
