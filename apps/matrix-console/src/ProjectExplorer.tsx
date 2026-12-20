import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Box, Database, Info, Search } from 'lucide-react';

/**
 * Project Explorer — live, read-only view of the canonical REM project
 * catalogue served by /api/projects. No local demonstration records are used:
 * every value comes from the authenticated Control Centre API, and the
 * evidence-gated delivery state is shown exactly as the API reports it.
 */

type DeliveryState =
  | 'DEMO' | 'LOCAL' | 'PLANNED' | 'IMPLEMENTED' | 'TESTED' | 'CONNECTED'
  | 'AUTHORIZED' | 'DEPLOYED' | 'VERIFIED' | 'BLOCKED' | 'UNKNOWN'
  | 'PARTIAL_REPORTED' | 'DOCUMENTATION_ONLY';

type Repo = {
  repository: string | null;
  role: string | null;
  verificationState: string;
  verifiedRef: string | null;
  verifiedCommit: string | null;
  confirmed: boolean;
  note: string | null;
};

type Project = {
  id: string;
  name: string;
  classification: string | null;
  domain: string | null;
  description: string | null;
  status: string;
  deliveryState: DeliveryState;
  declaredDeliveryState: DeliveryState;
  deliveryStateGated: boolean;
  deliveryStateReason: string | null;
  repositories: Repo[];
  relatedAgents: { id: string; resolved: boolean; name: string | null; status: string | null; departmentId: string | null }[];
  relatedSkills: { id: string; resolved: boolean; name: string | null }[];
  relatedIntegrations: {
    id: string; resolved: boolean; provider: string | null; operational: boolean;
    status: string; discoveryState: string; adapterImplemented: boolean;
    authorizationState: string; connectionState: string; availabilityReasons: string[];
  }[];
  unresolvedReferences: { agents: string[]; skills: string[]; integrations: string[] };
  provenance: Record<string, unknown> | null;
  knownGaps: string[];
  roadmap: string[];
  dependencies: string[];
  implementationHistory: { version?: string; date?: string; event?: string }[];
  evidence: { kind?: string; ref?: string }[];
  evidenceValidation: { kind: string | null; ref: string | null; valid: boolean; reason: string | null }[];
};

type Overview = {
  total: number;
  byDeliveryState: Record<string, number>;
  byClassification: Record<string, number>;
  verifiedRepositories: number;
  unverifiedRepositories: number;
  issueCount: number;
  statusVocabulary: string[];
};

type GithubHealth = {
  available: boolean;
  status: string;
  reason?: string;
  repositoryCount?: number;
  availableCount?: number;
  repositories: {
    projectId: string; projectName?: string; repository: string; status: string;
    reason?: string; branchCount?: number; branches?: string[];
    verifiedRef?: string | null; verifiedRefExists?: boolean | null;
    verifiedRefHeadSha?: string | null;
    pinnedCommit?: { status: string; shaMatches: boolean; reason?: string | null } | null;
  }[];
};

type Issue = { kind: string; severity: string; projectId?: string; message: string };

const STATE_TONE: Record<string, string> = {
  DEMO: 'red', LOCAL: 'neutral', PLANNED: 'gold', IMPLEMENTED: 'blue',
  TESTED: 'blue', CONNECTED: 'green', AUTHORIZED: 'violet', DEPLOYED: 'green',
  VERIFIED: 'green', BLOCKED: 'red', UNKNOWN: 'neutral',
  PARTIAL_REPORTED: 'gold', DOCUMENTATION_ONLY: 'blue',
};

function StateBadge({ state }: { state: string }) {
  return <span className={`badge ${STATE_TONE[state] || 'neutral'}`}>{state}</span>;
}

function Panel({ title, kicker, children }: { title: string; kicker: string; children: ReactNode }) {
  return <section className="panel"><div className="panel-heading"><h2>{title}</h2><span>{kicker}</span></div>{children}</section>;
}

export function ProjectExplorer() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [githubHealth, setGithubHealth] = useState<GithubHealth | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [list, ov, iss, gh] = await Promise.all([
          fetch('/api/projects').then((r) => r.json()),
          fetch('/api/projects/overview').then((r) => r.json()),
          fetch('/api/projects/issues').then((r) => r.json()),
          fetch('/api/projects/github-health').then((r) => r.json()),
        ]);
        if (cancelled) return;
        if (!list.success || !ov.success || !iss.success) throw new Error('Project API returned an error');
        setProjects(list.data.projects);
        setOverview(ov.data);
        setIssues(iss.data.issues || []);
        setGithubHealth(gh.success ? gh.data : null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Project API unavailable');
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    if (!projects) return [];
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => [p.id, p.name, p.domain, p.classification, ...p.repositories.map((r) => r.repository)]
      .filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [projects, query]);

  const selected = projects?.find((p) => p.id === selectedId) || null;

  if (error) {
    return <>
      <div className="page-header"><div><div className="eyebrow">PROJECT EXPLORER <span>·</span> <b>LIVE API</b></div><h1>Project <em>intelligence.</em></h1><p>Read-only view of the canonical REM project catalogue.</p></div></div>
      <div className="notice"><span><Info size={13} /></span><div><strong>Project API is unreachable</strong><p>{error}. Start the RADARMatrix server to see live project data. Nothing on this screen is fabricated.</p></div></div>
    </>;
  }
  if (!projects || !overview) {
    return <>
      <div className="page-header"><div><div className="eyebrow">PROJECT EXPLORER <span>·</span> <b>LIVE API</b></div><h1>Project <em>intelligence.</em></h1><p>Read-only view of the canonical REM project catalogue.</p></div></div>
      <div className="empty panel">Loading live project catalogue…</div>
    </>;
  }

  return <>
    <div className="page-header"><div>
      <div className="eyebrow">PROJECT EXPLORER <span>·</span> <b>LIVE API</b></div>
      <h1>Project <em>intelligence.</em></h1>
      <p>Royal Empire Management · RADARCharts by REM. Read-only; every value comes from the canonical project registry.</p>
    </div><span className="badge green">LIVE API DATA</span></div>

    <section className="metric-grid">
      <div className="metric"><span>PROJECTS</span><strong>{overview.total}</strong><small>registered in catalogue</small><i className="gold" /></div>
      <div className="metric"><span>VERIFIED REPOS</span><strong>{overview.verifiedRepositories}</strong><small>{overview.unverifiedRepositories} unverified</small><i className="green" /></div>
      <div className="metric"><span>INTEGRITY ISSUES</span><strong>{overview.issueCount}</strong><small>duplicates · gaps · stale</small><i className="violet" /></div>
      <div className="metric"><span>DELIVERY STATES</span><strong>{Object.keys(overview.byDeliveryState).length}</strong><small>distinct states in use</small><i className="blue" /></div>
    </section>

    <Panel title="Live GitHub repository health" kicker="DELEGATED READ-ONLY">
      {!githubHealth && <p className="caption">GitHub health status is unavailable from the Project API.</p>}
      {githubHealth && !githubHealth.available && <p className="caption">{githubHealth.status}: {githubHealth.reason || 'No live repository checks have been completed.'}</p>}
      {githubHealth && githubHealth.available && <>
        <p className="caption">{githubHealth.availableCount} of {githubHealth.repositoryCount} repository bindings inspected through delegated GitHub read-only access.</p>
        <div className="activity-list">
          {githubHealth.repositories.map((r) => <div className="activity" key={`${r.projectId}-${r.repository}`}>
            <span>{r.status === 'AVAILABLE' ? 'OK' : 'ERR'}</span>
            <div>
              <strong>{r.repository}</strong>
              <small>{r.projectName || r.projectId} · {r.status}{typeof r.branchCount === 'number' ? ` · ${r.branchCount} branches` : ''}</small>
              {r.verifiedRef && <small>Ref {r.verifiedRef}: {r.verifiedRefExists ? 'present' : 'not found'}{r.verifiedRefHeadSha ? ` · ${r.verifiedRefHeadSha.slice(0, 8)}` : ''}</small>}
              {r.pinnedCommit && <small>Pinned commit: {r.pinnedCommit.shaMatches ? 'found' : r.pinnedCommit.status}</small>}
              {r.reason && <small>{r.reason}</small>}
            </div>
          </div>)}
        </div>
      </>}
    </Panel>

    <div className="toolbar">
      <div className="search"><span><Search size={16} /></span><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search projects by name, domain, classification or repository…" /></div>
      <span className="result-count">{filtered.length} projects</span>
    </div>

    <div className="overview-grid">
      <Panel title="Project directory" kicker="CANONICAL REGISTRY">
        <div className="module-list">
          {filtered.map((p) => <div className="module-row" key={p.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedId(p.id)}>
            <span className="module-icon gold"><Box size={15} /></span>
            <div><strong>{p.name}</strong><small>{p.domain}</small></div>
            <StateBadge state={p.deliveryState} />
          </div>)}
          {filtered.length === 0 && <p className="caption">No project matches that search.</p>}
        </div>
      </Panel>

      <Panel title="Organisation overview" kicker="BY CLASSIFICATION">
        <div className="context-lines">
          {Object.entries(overview.byClassification).map(([cls, n]) => <p key={cls}><span>{cls}</span><strong>{n}</strong></p>)}
        </div>
        <div className="tag-cloud" style={{ marginTop: 12 }}>
          {overview.statusVocabulary.map((s) => <StateBadge key={s} state={s} />)}
        </div>
      </Panel>
    </div>

    {selected && <ProjectDetail project={selected} issues={issues.filter((i) => i.projectId === selected.id)} onClose={() => setSelectedId(null)} />}

    <Panel title="Catalogue integrity" kicker="DETECTED ISSUES">
      {issues.length === 0 && <p className="caption">No integrity issues detected.</p>}
      <div className="activity-list">
        {issues.slice(0, 20).map((i, idx) => <div className="activity" key={`${i.kind}-${idx}`}>
          <span>{i.severity === 'error' ? 'ERR' : i.severity === 'warning' ? 'WRN' : 'INF'}</span>
          <div><strong>{i.kind}</strong><small>{i.message}</small></div>
        </div>)}
      </div>
    </Panel>
  </>;
}

function ProjectDetail({ project, issues, onClose }: { project: Project; issues: Issue[]; onClose: () => void }) {
  return <>
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-heading"><h2>{project.name}</h2><span>{project.id}</span></div>
      <p className="caption">{project.description}</p>
      <div className="context-lines">
        <p><span>Classification</span><strong>{project.classification}</strong></p>
        <p><span>Domain</span><strong>{project.domain}</strong></p>
        <p><span>Delivery state</span><strong><StateBadge state={project.deliveryState} /></strong></p>
        {project.deliveryStateGated && project.deliveryStateReason && <p><span>Evidence gate</span><strong>{project.deliveryStateReason}</strong></p>}
        <p><span>Declared state</span><strong>{project.declaredDeliveryState}</strong></p>
      </div>
      <button className="panel-link" onClick={onClose}>Close detail <span><ArrowRight size={13} /></span></button>
    </section>

    <div className="overview-grid">
      <Panel title="Repositories" kicker="VERIFICATION STATE">
        {project.repositories.length === 0 && <p className="caption">No repository binding registered.</p>}
        {project.repositories.map((r) => <div className="module-row" key={r.repository || r.role}>
          <span className="module-icon blue"><Database size={15} /></span>
          <div><strong>{r.repository}</strong><small>{r.role}{r.verifiedRef ? ` · ${r.verifiedRef}` : ''}</small></div>
          <span className={`badge ${r.confirmed ? 'green' : 'gold'}`}>{r.verificationState}</span>
        </div>)}
      </Panel>

      <Panel title="Connected agents & skills" kicker="RESOLVED RELATIONSHIPS">
        {project.relatedAgents.length === 0 && <p className="caption">No agent assigned to this project.</p>}
        {project.relatedAgents.map((a) => <div className="module-row" key={a.id}>
          <span className="module-icon violet"><Box size={15} /></span>
          <div><strong>{a.name || a.id}</strong><small>{a.departmentId || 'no department'}</small></div>
          <span className={`badge ${a.resolved ? 'blue' : 'red'}`}>{a.status || 'UNRESOLVED'}</span>
        </div>)}
        <div className="tag-cloud" style={{ marginTop: 10 }}>
          {project.relatedSkills.map((s) => <span key={s.id} className={`badge ${s.resolved ? 'neutral' : 'red'}`}>{s.id}</span>)}
        </div>
      </Panel>
    </div>

    <div className="overview-grid">
      <Panel title="Integration requirements" kicker="CATALOGUE">
        {project.relatedIntegrations.length === 0 && <p className="caption">No integration requirement declared.</p>}
        {project.relatedIntegrations.map((i) => <div className="module-row" key={i.id}>
          <span className="module-icon gold"><Box size={15} /></span>
          <div><strong>{i.id}</strong><small>{i.provider || 'unknown provider'}</small></div>
          <span className={`badge ${i.operational ? 'green' : i.status === 'ACCESS_DENIED' ? 'red' : 'gold'}`}>{i.status}</span>
          <small>{i.discoveryState} · {i.authorizationState} · {i.connectionState}</small>
        </div>)}
      </Panel>

      <Panel title="Build progress & outstanding work" kicker="ROADMAP">
        {project.roadmap.length === 0 && <p className="caption">No roadmap recorded.</p>}
        <div className="activity-list">{project.roadmap.map((r, i) => <div className="activity" key={i}><span>{String(i + 1).padStart(2, '0')}</span><div><strong>{r}</strong></div></div>)}</div>
      </Panel>
    </div>

    <div className="overview-grid">
      <Panel title="Verification evidence" kicker="EVIDENCE">
        {project.evidence.length === 0 && <p className="caption">No verification evidence recorded. Gated states are not claimed.</p>}
        {project.evidence.map((e, i) => {
          const validation = project.evidenceValidation?.[i];
          return <div className="activity" key={i}>
            <span>{validation ? (validation.valid ? 'OK' : 'REJ') : 'EV'}</span>
            <div><strong>{e.kind}</strong><small>{e.ref}{validation?.reason ? ` · ${validation.reason}` : ''}</small></div>
          </div>;
        })}
      </Panel>

      <Panel title="Known blockers & gaps" kicker="HONEST GAPS">
        {project.knownGaps.length === 0 && <p className="caption">No known gaps recorded.</p>}
        <div className="activity-list">{project.knownGaps.map((g, i) => <div className="activity" key={i}><span>GAP</span><div><strong>{g}</strong></div></div>)}</div>
        {issues.length > 0 && <p className="caption">{issues.length} catalogue issue(s) affect this project.</p>}
      </Panel>
    </div>

    <Panel title="Activity & audit history" kicker="IMPLEMENTATION HISTORY">
      {project.implementationHistory.length === 0 && <p className="caption">No implementation history recorded.</p>}
      <div className="activity-list">{project.implementationHistory.map((h, i) => <div className="activity" key={i}><span>{h.version || 'v'}</span><div><strong>{h.event}</strong><small>{h.date}</small></div></div>)}</div>
    </Panel>
  </>;
}
