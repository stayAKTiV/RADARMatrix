export declare class WorkspaceError extends Error {
  constructor(code: string, message: string, status?: number, details?: Record<string, unknown>);
  code: string;
  status: number;
  details: Record<string, unknown>;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  root: string;
}

export interface WorkspaceTreeNode {
  name: string;
  path: string;
  kind: "file" | "dir";
  size?: number;
  children?: WorkspaceTreeNode[];
}

export interface WorkspaceService {
  status(): {
    connected: boolean;
    mode: string;
    projects: Array<{ id: string; name: string }>;
    error: string | null;
    capabilities: Record<string, boolean>;
  };
  listProjects(): WorkspaceProject[];
  tree(projectId: string): { projectId: string; root: string; children: WorkspaceTreeNode[]; truncated: boolean };
  readFile(projectId: string, path: string): { path: string; content: string; size: number; language: string };
}

export declare function createWorkspaceService(options?: {
  env?: Record<string, string | undefined>;
  rootsOverride?: Record<string, string> | null;
}): WorkspaceService;

export declare function loadWorkspaceRoots(env?: Record<string, string | undefined>): {
  roots: Record<string, string>;
  configured: boolean;
  error?: string;
};
