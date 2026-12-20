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

export const api = {
  health: () => request<ApiHealth>('/api/health'),
  agents: () => request<{ agents: ApiAgent[]; count: number }>('/api/agents'),
  skills: () => request<{ skills: ApiSkill[]; count: number }>('/api/skills'),
  knowledge: () => request<{ cues: ApiCue[]; count: number }>('/api/knowledge'),
  connections: () => request<{ records: ApiConnection[]; count: number }>('/api/connections'),
  chat: (message: string, history: { role: string; content: string }[]) =>
    request<ApiChatReply>('/api/chat', { method: 'POST', body: JSON.stringify({ message, history }) }),
  plan: (goal: string) => request<ApiPlan>('/api/plan', { method: 'POST', body: JSON.stringify({ goal }) }),
  memory: (agentId: string) => request<{ records: unknown[] }>(`/api/memory?agentId=${encodeURIComponent(agentId)}`),
};
