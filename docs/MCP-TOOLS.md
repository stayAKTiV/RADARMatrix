# RADARMatrix MCP repository tools

## Implemented read-only tools

- `radar.health` — runtime mode, workspace connection state, and authorized project summaries.
- `radar.list_projects` — projects explicitly authorized for the authenticated workspace.
- `radar.inspect_project` — confined project file tree without absolute host paths.
- `radar.search_code` — bounded, case-insensitive lexical search over text files.
- `radar.read_file` — confined project-relative text file reading.
- `radar.load_skill` — registered skill content with a SHA-256 integrity hash.
- `radar.list_agents` — the existing agent registry.

All tools use the existing gateway authentication, workspace membership, RBAC, OAuth scope, schema validation, and audit pipeline. They are read-only and do not execute repository commands or modify files.

## Workspace configuration

`RADARMATRIX_WORKSPACE_ROOTS` is a JSON object mapping registered project IDs to absolute host directories. It is server-side configuration and must never be sent by an agent.

`RADARMATRIX_WORKSPACE_PROJECTS` is a separate JSON object mapping workspace IDs to allowed project ID arrays. Both are required for repository access. If the map is missing, malformed, or does not contain the requested workspace/project, access is denied. This prevents workspace membership from implicitly granting every registered repository.

```json
{
  "workspace_id_placeholder": ["project_id_placeholder"]
}
```

Project paths remain confined by the workspace service, including traversal and symlink-escape checks. Project listing and inspection responses omit host root paths. Search is lexical, not semantic, and skips binary or oversized files with an explicit truncation/error indicator.

## Verification

```bash
node --test tests/repository-tools.test.mjs
node --test tests/mcp-server.test.mjs
npm run typecheck
```

The tests use temporary projects and verify real content, authorized project filtering, traversal rejection, strict schemas, malformed allowlists, and skill integrity hashes.

## Not implemented by this increment

Task creation/execution, workspace editing, approved command execution, builds, activity retrieval, and draft pull requests remain separate Laboratory, worker, and GitHub phases. They are not advertised as successful implementations.
