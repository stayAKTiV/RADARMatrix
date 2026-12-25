import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createWorkspaceService,
  WorkspaceError,
} from "../../matrix-api/workspace.mjs";
import type {
  WorkspaceService,
  WorkspaceTreeNode,
} from "../../matrix-api/workspace.mjs";

const SKILLS_ROOT = fileURLToPath(new URL("../../agent-skills/", import.meta.url));
const MAX_SEARCH_FILES = 200;
const MAX_SEARCH_FILE_BYTES = 128 * 1024;
const MAX_SEARCH_RESULTS = 50;
const MAX_SKILL_BYTES = 512 * 1024;
const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".zip", ".gz", ".tar",
  ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".wav", ".exe", ".bin",
]);

export class RepositoryToolError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "RepositoryToolError";
    this.code = code;
    this.status = status;
  }
}

type Environment = Record<string, string | undefined>;
type Parameters = Record<string, unknown>;

function allowedProjectIds(
  workspace: WorkspaceService,
  env: Environment,
  workspaceId: string,
): string[] {
  const raw = env.RADARMATRIX_WORKSPACE_PROJECTS;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const ids = (parsed as Record<string, unknown>)[workspaceId];
    if (!Array.isArray(ids)) return [];
    const registered = new Set(workspace.listProjects().map((project) => project.id));
    const allowed: string[] = [];
    for (const id of ids) {
      if (typeof id === "string" && registered.has(id) && !allowed.includes(id)) allowed.push(id);
    }
    return allowed;
  } catch {
    return [];
  }
}

function requireProject(
  workspace: WorkspaceService,
  env: Environment,
  workspaceId: string,
  projectId: unknown,
): string {
  if (typeof projectId !== "string" || !projectId) {
    throw new WorkspaceError("INVALID_PROJECT", "A project_id is required", 400);
  }
  if (!allowedProjectIds(workspace, env, workspaceId).includes(projectId)) {
    throw new WorkspaceError("PROJECT_FORBIDDEN", "The project is not authorized for this workspace", 403);
  }
  return projectId;
}

function projectSummaries(workspace: WorkspaceService, env: Environment, workspaceId: string) {
  const registered = new Map(workspace.listProjects().map((project) => [project.id, project]));
  return allowedProjectIds(workspace, env, workspaceId).map((id) => ({
    id,
    name: registered.get(id)?.name || id,
  }));
}

function flattenFiles(nodes: WorkspaceTreeNode[]): WorkspaceTreeNode[] {
  const files: WorkspaceTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "file") files.push(node);
    if (node.children) files.push(...flattenFiles(node.children));
  }
  return files;
}

function searchCode(
  workspace: WorkspaceService,
  env: Environment,
  workspaceId: string,
  params: Parameters,
): Record<string, unknown> {
  const projectId = requireProject(workspace, env, workspaceId, params.project_id);
  if (typeof params.query !== "string" || params.query.trim().length < 2 || params.query.length > 200) {
    throw new RepositoryToolError("INVALID_QUERY", "query must contain 2 to 200 characters", 400);
  }
  const query = params.query.trim().toLowerCase();
  const requestedLimit = params.limit === undefined ? 20 : params.limit;
  if (typeof requestedLimit !== "number" || !Number.isInteger(requestedLimit) || requestedLimit < 1) {
    throw new RepositoryToolError("INVALID_LIMIT", "limit must be a positive integer", 400);
  }
  const limit = Math.min(requestedLimit, MAX_SEARCH_RESULTS);
  const tree = workspace.tree(projectId);
  const allFiles = flattenFiles(tree.children || []);
  const candidates = allFiles.filter((file) => {
    const extension = file.name.includes(".") ? `.${file.name.split(".").pop()?.toLowerCase()}` : "";
    return !BINARY_EXTENSIONS.has(extension) && (file.size || 0) <= MAX_SEARCH_FILE_BYTES;
  });
  const results: Array<{ path: string; line: number; excerpt: string }> = [];
  let matchCount = 0;
  let errors = 0;
  let truncated = allFiles.length > candidates.length || allFiles.length > MAX_SEARCH_FILES;
  for (const file of candidates.slice(0, MAX_SEARCH_FILES)) {
    let content: string;
    try {
      content = workspace.readFile(projectId, file.path).content;
    } catch {
      errors += 1;
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].toLowerCase().includes(query)) continue;
      matchCount += 1;
      if (results.length < limit) {
        results.push({
          path: file.path,
          line: index + 1,
          excerpt: lines[index].trim().slice(0, 300),
        });
      }
    }
    if (results.length >= limit && matchCount >= limit) truncated = true;
  }
  if (errors > 0) truncated = true;
  return {
    project_id: projectId,
    query: params.query,
    results,
    returned: results.length,
    total: matchCount,
    truncated,
    errors,
  };
}

function loadSkill(params: Parameters): Record<string, unknown> {
  const skillId = params.skill_id;
  if (typeof skillId !== "string" || !skillId) {
    throw new RepositoryToolError("INVALID_SKILL", "skill_id is required", 400);
  }
  let registry: { skills?: Array<Record<string, unknown>> };
  try {
    registry = JSON.parse(readFileSync(resolve(SKILLS_ROOT, "registry.json"), "utf8"));
  } catch {
    throw new RepositoryToolError("SKILL_REGISTRY_UNAVAILABLE", "The skill registry is unavailable", 503);
  }
  const skill = (registry.skills || []).find((entry) => entry.id === skillId);
  if (!skill || typeof skill.file !== "string") {
    throw new RepositoryToolError("SKILL_NOT_FOUND", `Unknown skill: ${skillId}`, 404);
  }
  const file = resolve(SKILLS_ROOT, skill.file);
  const relation = relative(SKILLS_ROOT, file);
  if (relation.startsWith("..") || isAbsolute(relation)) {
    throw new RepositoryToolError("SKILL_PATH_FORBIDDEN", "Skill path escapes the registry", 403);
  }
  if (!existsSync(file)) {
    throw new RepositoryToolError("SKILL_NOT_FOUND", `Skill file is missing: ${skillId}`, 404);
  }
  const realRoot = realpathSync(SKILLS_ROOT);
  const realFile = realpathSync(file);
  const realRelation = relative(realRoot, realFile);
  if (realRelation.startsWith("..") || isAbsolute(realRelation)) {
    throw new RepositoryToolError("SKILL_PATH_FORBIDDEN", "Skill path resolves outside the registry", 403);
  }
  const content = readFileSync(realFile, "utf8");
  if (Buffer.byteLength(content, "utf8") > MAX_SKILL_BYTES) {
    throw new RepositoryToolError("SKILL_TOO_LARGE", "Skill file is too large", 413);
  }
  return {
    id: skill.id,
    name: skill.name || skillId,
    description: skill.description || null,
    file: skill.file,
    content,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    localExtension: skill.localExtension === true,
  };
}

export function executeRepositoryTool(
  tool: string,
  params: Parameters,
  workspaceId: string,
  env: Environment = process.env,
  workspace?: WorkspaceService,
): Record<string, unknown> {
  const service = workspace || createWorkspaceService({ env });
  switch (tool) {
    case "radar.health": {
      const status = service.status();
      return {
        status: "ok",
        runtimeMode: env.RADARMATRIX_RUNTIME_MODE || "fail_closed",
        workspace_id: workspaceId,
        workspaceConnected: status.connected,
        projects: projectSummaries(service, env, workspaceId),
        capabilities: status.capabilities,
        configurationError: status.error,
      };
    }
    case "radar.list_projects": {
      const status = service.status();
      return {
        connected: status.connected,
        mode: status.mode,
        allowlistConfigured: Boolean(env.RADARMATRIX_WORKSPACE_PROJECTS),
        projects: projectSummaries(service, env, workspaceId),
      };
    }
    case "radar.inspect_project": {
      const projectId = requireProject(service, env, workspaceId, params.project_id);
      const tree = service.tree(projectId);
      return { project_id: projectId, children: tree.children, truncated: tree.truncated };
    }
    case "radar.search_code":
      return searchCode(service, env, workspaceId, params);
    case "radar.read_file": {
      const projectId = requireProject(service, env, workspaceId, params.project_id);
      if (typeof params.path !== "string" || !params.path) {
        throw new WorkspaceError("INVALID_PATH", "A file path is required", 400);
      }
      return service.readFile(projectId, params.path);
    }
    case "radar.load_skill":
      return loadSkill(params);
    default:
      throw new RepositoryToolError("UNKNOWN_TOOL", `Unknown repository tool: ${tool}`, 404);
  }
}
