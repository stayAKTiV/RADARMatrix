/**
 * Read-only live repository inspection through the existing delegated GitHub
 * adapter. This module never creates credentials or grants. Both the adapter
 * and the per-repository authority resolver must be supplied by the trusted
 * server composition root.
 */

function parseJson(result) {
  if (!result || result.status !== 'executed' || typeof result.stdout !== 'string') return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

function splitRepository(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return null;
  const [owner, repo] = value.split('/');
  return { owner, repo };
}

function executionStatus(result) {
  if (!result || result.status !== 'executed') {
    return result && result.status === 'denied' ? 'DENIED' : 'UNAVAILABLE';
  }
  return 'AVAILABLE';
}

export async function inspectProjectsWithGitHub({ projects = [], adapter = null, authorityFor = null, now = () => new Date().toISOString() } = {}) {
  const generatedAt = now();
  if (!adapter || typeof adapter.execute !== 'function' || adapter.status !== 'connected') {
    return { generatedAt, available: false, status: 'ADAPTER_UNAVAILABLE', reason: 'The delegated GitHub read-only adapter is not configured.', repositories: [] };
  }
  if (typeof authorityFor !== 'function') {
    return { generatedAt, available: false, status: 'DELEGATED_AUTHORITY_NOT_CONFIGURED', reason: 'No trusted per-repository delegated-authority resolver is configured.', repositories: [] };
  }

  const bindings = [];
  for (const project of projects) {
    for (const binding of project.repositories || []) {
      if (binding.repository) bindings.push({ projectId: project.id, projectName: project.name, binding });
    }
  }

  const results = [];
  for (const item of bindings) {
    const repository = splitRepository(item.binding.repository);
    if (!repository) {
      results.push({ projectId: item.projectId, repository: item.binding.repository, status: 'INVALID_REPOSITORY_REFERENCE', reason: 'Repository must use owner/name format.' });
      continue;
    }

    let authority;
    try {
      authority = await authorityFor({ projectId: item.projectId, repository: item.binding.repository, action: 'read' });
    } catch {
      authority = null;
    }
    if (!authority || !authority.agent_id || !authority.workspace_id || !authority.grant) {
      results.push({ projectId: item.projectId, repository: item.binding.repository, status: 'DELEGATED_AUTHORITY_UNAVAILABLE', reason: 'No valid delegated read grant was supplied by the trusted server.' });
      continue;
    }

    let branchesResult;
    try {
      branchesResult = await adapter.execute({
        command: 'github.read.branches',
        args: repository,
        authority,
      });
    } catch {
      branchesResult = null;
    }
    const branchesStatus = executionStatus(branchesResult);
    const branches = parseJson(branchesResult);
    if (branchesStatus !== 'AVAILABLE' || !Array.isArray(branches)) {
      results.push({
        projectId: item.projectId, repository: item.binding.repository,
        status: branchesStatus, reason: branchesResult?.notes || 'GitHub branches response was unavailable or invalid.',
      });
      continue;
    }

    const branchNames = branches.map((b) => b && b.name).filter((name) => typeof name === 'string');
    const verifiedRef = item.binding.verifiedRef || null;
    const matchedBranch = verifiedRef ? branches.find((b) => b && b.name === verifiedRef) : null;
    let pinnedCommit = null;
    if (item.binding.verifiedCommit) {
      try {
        const commitResult = await adapter.execute({
          command: 'github.read.commit',
          args: { ...repository, sha: item.binding.verifiedCommit },
          authority,
        });
        const commit = parseJson(commitResult);
        pinnedCommit = {
          status: executionStatus(commitResult),
          shaMatches: Boolean(commit && commit.sha === item.binding.verifiedCommit),
          reason: commitResult?.notes || null,
        };
      } catch {
        pinnedCommit = { status: 'UNAVAILABLE', shaMatches: false, reason: 'commit inspection failed' };
      }
    }

    results.push({
      projectId: item.projectId,
      projectName: item.projectName,
      repository: item.binding.repository,
      status: 'AVAILABLE',
      branchCount: branchNames.length,
      branches: branchNames,
      verifiedRef,
      verifiedRefExists: verifiedRef ? Boolean(matchedBranch) : null,
      verifiedRefHeadSha: matchedBranch?.commit?.sha || null,
      pinnedCommit,
      checkedAt: generatedAt,
    });
  }

  const availableCount = results.filter((r) => r.status === 'AVAILABLE').length;
  const status = results.length === 0 ? 'NO_REPOSITORIES'
    : availableCount === results.length ? 'AVAILABLE'
      : availableCount > 0 ? 'PARTIAL' : 'UNAVAILABLE';
  return { generatedAt, available: availableCount > 0, status, repositoryCount: results.length, availableCount, repositories: results };
}
