import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.RADARMATRIX_RUNTIME_MODE = "test";

const { handleRequest, validateRequest } = await import("../apps/mcp-server/src/mcp-gateway.ts");
const { TOOL_REGISTRY, validateRegistry } = await import("../apps/mcp-server/src/chatgpt-app-contract.ts");

let directory;
let projectRoot;
let otherRoot;
let previousEnv;

before(() => {
  directory = mkdtempSync(join(tmpdir(), "radarmatrix-repository-tools-"));
  projectRoot = join(directory, "project");
  otherRoot = join(directory, "other");
  mkdirSync(join(projectRoot, "src"), { recursive: true });
  mkdirSync(otherRoot, { recursive: true });
  writeFileSync(join(projectRoot, "README.md"), "alpha\nradar needle here\n");
  writeFileSync(join(projectRoot, "src", "code.ts"), "const radarValue = 1;\n");
  writeFileSync(join(otherRoot, "secret.txt"), "not authorized\n");
  writeFileSync(join(directory, "outside.txt"), "outside\n");
  previousEnv = {
    roots: process.env.RADARMATRIX_WORKSPACE_ROOTS,
    projects: process.env.RADARMATRIX_WORKSPACE_PROJECTS,
  };
});

beforeEach(() => {
  process.env.RADARMATRIX_WORKSPACE_ROOTS = JSON.stringify({
    project_test: projectRoot,
    other_project: otherRoot,
  });
  process.env.RADARMATRIX_WORKSPACE_PROJECTS = JSON.stringify({
    w_dev: ["project_test"],
  });
});

after(() => {
  if (previousEnv.roots === undefined) delete process.env.RADARMATRIX_WORKSPACE_ROOTS;
  else process.env.RADARMATRIX_WORKSPACE_ROOTS = previousEnv.roots;
  if (previousEnv.projects === undefined) delete process.env.RADARMATRIX_WORKSPACE_PROJECTS;
  else process.env.RADARMATRIX_WORKSPACE_PROJECTS = previousEnv.projects;
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function call(tool, params) {
  return handleRequest({
    tool,
    params: { workspace_id: "w_dev", ...params },
    context: {
      caller_id: "admin_123",
      workspace_id: "w_dev",
      request_id: "repo-tool-test",
      timestamp: new Date().toISOString(),
    },
  });
}

test("repository tool contracts are valid and strict", () => {
  assert.equal(validateRegistry().valid, true);
  for (const name of [
    "radar.health",
    "radar.list_projects",
    "radar.inspect_project",
    "radar.search_code",
    "radar.read_file",
    "radar.load_skill",
  ]) {
    assert.ok(TOOL_REGISTRY[name], name);
    assert.equal(TOOL_REGISTRY[name].input_schema.additionalProperties, false);
  }
  const invalid = validateRequest({
    tool: "radar.read_file",
    params: { workspace_id: "w_dev", project_id: "project_test", path: 42 },
    context: { caller_id: "admin_123", workspace_id: "w_dev" },
  });
  assert.ok(invalid.some((error) => error.includes("Invalid type")));
  const unknown = validateRequest({
    tool: "radar.read_file",
    params: { workspace_id: "w_dev", project_id: "project_test", path: "README.md", extra: true },
    context: { caller_id: "admin_123", workspace_id: "w_dev" },
  });
  assert.ok(unknown.some((error) => error.includes("Unknown field")));
});

test("project listing and inspection expose only authorized safe metadata", () => {
  const listed = call("radar.list_projects", {});
  assert.equal(listed.success, true);
  assert.deepEqual(listed.data.projects, [{ id: "project_test", name: "project_test" }]);
  assert.equal(JSON.stringify(listed.data).includes(directory), false);

  const inspected = call("radar.inspect_project", { project_id: "project_test" });
  assert.equal(inspected.success, true);
  assert.equal(inspected.data.project_id, "project_test");
  assert.ok(inspected.data.children.some((entry) => entry.path === "README.md"));
  assert.equal("root" in inspected.data, false);

  const health = call("radar.health", {});
  assert.equal(health.success, true);
  assert.equal(health.data.runtimeMode, "test");
  assert.deepEqual(health.data.projects, [{ id: "project_test", name: "project_test" }]);
});

test("file reads and lexical search use confined real content", () => {
  const read = call("radar.read_file", { project_id: "project_test", path: "README.md" });
  assert.equal(read.success, true);
  assert.match(read.data.content, /radar needle/);

  const search = call("radar.search_code", { project_id: "project_test", query: "needle" });
  assert.equal(search.success, true);
  assert.equal(search.data.total, 1);
  assert.equal(search.data.results[0].path, "README.md");
  assert.equal(search.data.results[0].line, 2);
});

test("project and path restrictions fail closed", () => {
  const forbidden = call("radar.read_file", { project_id: "other_project", path: "secret.txt" });
  assert.equal(forbidden.success, false);
  assert.equal(forbidden.error.code, "PROJECT_FORBIDDEN");

  const traversal = call("radar.read_file", { project_id: "project_test", path: "../outside.txt" });
  assert.equal(traversal.success, false);
  assert.equal(traversal.error.code, "PATH_ESCAPE");

  const missing = call("radar.read_file", { project_id: "project_test", path: "missing.txt" });
  assert.equal(missing.success, false);
  assert.equal(missing.error.code, "FILE_NOT_FOUND");
});

test("malformed project allowlists do not grant access", () => {
  process.env.RADARMATRIX_WORKSPACE_PROJECTS = "not-json";
  const listed = call("radar.list_projects", {});
  assert.equal(listed.success, true);
  assert.deepEqual(listed.data.projects, []);
  const forbidden = call("radar.inspect_project", { project_id: "project_test" });
  assert.equal(forbidden.success, false);
  assert.equal(forbidden.error.code, "PROJECT_FORBIDDEN");
});

test("skill loading returns registered content and a real hash", () => {
  const loaded = call("radar.load_skill", { skill_id: "radar-vibe-queue" });
  assert.equal(loaded.success, true);
  assert.equal(loaded.data.id, "radar-vibe-queue");
  assert.match(loaded.data.content, /RADAR/);
  assert.match(loaded.data.sha256, /^[a-f0-9]{64}$/);

  const missing = call("radar.load_skill", { skill_id: "not-a-skill" });
  assert.equal(missing.success, false);
  assert.equal(missing.error.code, "SKILL_NOT_FOUND");
});
