/**
 * Matrix IDE — remote workspace adapter.
 *
 * Talks to the authenticated Matrix API workspace routes. The IDE uses this
 * when the server reports a connected workspace; otherwise it keeps the
 * clearly-labelled browser-local fallback. Nothing here pretends a connection
 * exists: every call surfaces the real HTTP result or throws.
 */

export interface RemoteWorkspaceStatus {
  connected: boolean;
  mode: 'server-workspace' | 'local-fallback';
  projects: { id: string; name: string }[];
  error: string | null;
  capabilities: { browse: boolean; read: boolean; write: boolean; git: boolean; terminal: boolean };
}

export interface RemoteTreeNode {
  name: string;
  path: string;
  kind: 'file' | 'dir';
  size?: number;
  children?: RemoteTreeNode[];
}

export interface RemoteGitStatus {
  available: boolean;
  reason?: string;
  branch?: string;
  changes?: { status: string; path: string }[];
  clean?: boolean;
  head?: { sha: string | null; subject: string | null; committedAt: string | null };
}

export interface RemoteTerminalResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  cwd: string;
}

export interface RemoteExtension {
  id: string;
  name: string;
  kind: string;
  origin: string;
  trustLevel: string;
  lifecycle: string;
  requestedPermissions: string[];
  note?: string | null;
  executable?: boolean;
}

export interface RemoteIntegration {
  id: string;
  provider: string;
  category: string;
  lifecycleState: string;
  connectionState: string;
  adapterImplemented: boolean;
  adapter?: string | null;
  permissionScope?: string;
  supportedActions?: string[];
  inputSchema?: Record<string, unknown> | null;
  outputSchema?: Record<string, unknown> | null;
  executionReady: boolean;
  executionReason?: string;
  executableActions?: string[];
  writeActions?: string[];
  consentActions?: string[];
  approvalReady?: boolean;
  consentReady?: boolean;
  requiredScopes?: Record<string, string[]>;
  credentialRefs?: string[];
  assignments?: { type: string; targetId: string; scopes?: string[] }[];
  authorizationState?: string;
  discoveryState?: string;
  lastHealthCheck?: string | null;
  lastHealthResult?: { available: boolean; latencyMs?: number | null; detail?: string | null } | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const message = payload?.error?.message || `Request failed (${response.status})`;
    throw new Error(message);
  }
  return payload.data as T;
}

export const remoteWorkspace = {
  status: () => request<RemoteWorkspaceStatus>('/api/workspace/status'),
  projects: () => request<{ projects: { id: string; name: string }[] }>('/api/workspace/projects'),
  tree: (projectId: string) => request<{ projectId: string; children: RemoteTreeNode[]; truncated: boolean }>(`/api/workspace/tree/${encodeURIComponent(projectId)}`),
  readFile: (projectId: string, path: string) =>
    request<{ path: string; content: string; size: number; language: string }>(`/api/workspace/file/${encodeURIComponent(projectId)}?path=${encodeURIComponent(path)}`),
  writeFile: (projectId: string, path: string, content: string) =>
    request<{ path: string; size: number; saved: boolean }>(`/api/workspace/file/${encodeURIComponent(projectId)}`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  gitStatus: (projectId: string) => request<RemoteGitStatus>(`/api/workspace/git/${encodeURIComponent(projectId)}`),
  terminal: (projectId: string, command: string) =>
    request<RemoteTerminalResult>('/api/workspace/terminal', { method: 'POST', body: JSON.stringify({ projectId, command }) }),
  extensions: () => request<{ extensions: RemoteExtension[]; permissionReview: unknown[] }>('/api/extensions'),
  extensionAction: (id: string, action: 'review' | 'install' | 'configure' | 'enable' | 'disable' | 'remove', body: Record<string, unknown> = {}) =>
    request<{ extension: RemoteExtension }>(`/api/extensions/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
  integrations: () => request<{ integrations: RemoteIntegration[]; summary: { totalIntegrations: number; stateCounts: Record<string, number> } }>('/api/integrations'),
  integrationAction: (id: string, action: string, input: Record<string, unknown>, assignment: { type: string; targetId: string }, approvalToken?: string, consentToken?: string) =>
    request<{ requestId: string; integrationId: string; action: string; result: unknown }>(`/api/integrations/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`, {
      method: 'POST',
      body: JSON.stringify({
        input,
        targetType: assignment.type,
        targetId: assignment.targetId,
        ...(approvalToken ? { approvalToken } : {}),
        ...(consentToken ? { consentToken } : {}),
      }),
    }),
};
