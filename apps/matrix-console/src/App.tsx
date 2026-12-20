import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Box,
  Cable,
  Check,
  ChevronDown,
  Cloud,
  Code,
  Database,
  HelpCircle,
  Hexagon,
  Info,
  LayoutDashboard,
  Library,
  MessageSquare,
  MoreHorizontal,
  Network,
  Orbit,
  Plug,
  Search,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { NeuralBrain } from './neural/NeuralBrain';
import { CommandPromptMark } from './CommandPromptMark';
import { ProjectExplorer } from './ProjectExplorer';

// The IDE carries CodeMirror 6 (~600 kB). It is a separate surface, so it is
// code-split: the console shell must not pay for the editor on first paint.
const MatrixIDE = lazy(() => import('./ide/MatrixIDE').then((module) => ({ default: module.MatrixIDE })));

type Screen = 'overview' | 'chat' | 'agents' | 'skills' | 'knowledge' | 'tasks' | 'projects' | 'connections' | 'operator' | 'ide' | 'cloud' | 'halo' | 'control';
type Status = 'Implemented' | 'Connected' | 'Planned' | 'Unavailable' | 'Demo only';

const nav: { id: Screen; label: string; icon: LucideIcon; group: string }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: 'Workspace' },
  { id: 'chat', label: 'RADAR Chat', icon: MessageSquare, group: 'Workspace' },
  { id: 'agents', label: 'Agent Network', icon: Network, group: 'Workspace' },
  { id: 'skills', label: 'Skills Library', icon: Library, group: 'Workspace' },
  { id: 'knowledge', label: 'Knowledge Centre', icon: BookOpen, group: 'Workspace' },
  { id: 'tasks', label: 'Task Centre', icon: Check, group: 'Workspace' },
  { id: 'projects', label: 'Project Explorer', icon: Box, group: 'Workspace' },
  { id: 'ide', label: 'Matrix IDE', icon: Code, group: 'Workspace' },
  { id: 'connections', label: 'Connections', icon: Plug, group: 'System' },
  { id: 'control', label: 'Control Centre', icon: SlidersHorizontal, group: 'System' },
  { id: 'operator', label: 'Operator Screen', icon: Orbit, group: 'Future surfaces' },
  { id: 'cloud', label: 'Cloud Computer', icon: Cloud, group: 'Future surfaces' },
  { id: 'halo', label: 'Halo OS', icon: Hexagon, group: 'Future surfaces' },
];

const agents = [
  { name: 'RADAR Orchestrator', code: 'RM-00', role: 'Routing & review', skill: 'radar-vibe-queue', tone: 'gold', status: 'Plan-only' },
  { name: 'Web Engineer', code: 'WEB-04', role: 'Product implementation', skill: 'web-development', tone: 'blue', status: 'Available' },
  { name: 'Agent Architect', code: 'ARC-02', role: 'Tools & orchestration', skill: 'universal-agent-architect', tone: 'violet', status: 'Available' },
  { name: 'Debug Responder', code: 'DBG-06', role: 'Incidents & regressions', skill: 'debug-incident', tone: 'red', status: 'Available' },
  { name: 'Market Intelligence', code: 'MKT-07', role: 'Company & market research', skill: 'market-intelligence', tone: 'green', status: 'Available' },
  { name: 'Product Study Analyst', code: 'STU-08', role: 'Authorized product study', skill: 'authorized-product-study', tone: 'gold', status: 'Available' },
];

const skills = [
  ['radar-vibe-queue', 'Task router', 'Routes a request to the smallest useful specialist set.', 'Orchestrator'],
  ['web-development', 'Web engineering', 'Accessibility, security, performance and product implementation.', 'Web Engineer'],
  ['universal-agent-architect', 'Agent architecture', 'Designs tools, memory, approvals, evaluation and orchestration.', 'Agent Architect'],
  ['debug-incident', 'Debug & incident', 'Separates evidence, hypotheses, mitigations and follow-up.', 'Debug Responder'],
  ['market-intelligence', 'Market intelligence', 'Company, market and financial research workflows.', 'Market Intelligence'],
  ['authorized-product-study', 'Product study', 'Permitted study of product behavior and independent equivalents.', 'Product Study Analyst'],
];

const future: Record<string, { title: string; description: string; status: Status }> = {
  operator: { title: 'Operator Screen', description: 'A future surface for approval-aware operator workflows.', status: 'Planned' },
  cloud: { title: 'Cloud Computer', description: 'No connected remote computer or terminal is exposed by this prototype.', status: 'Unavailable' },
  halo: { title: 'Halo OS', description: 'A future ambient workspace surface for RADAR operations.', status: 'Planned' },
};

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

/** Resolve the initial screen from the URL so surfaces are deep-linkable. */
function screenFromLocation(): Screen {
  const segment = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
  return (nav.some((item) => item.id === segment) ? segment : 'overview') as Screen;
}

function App() {
  const [screen, setScreen] = useState<Screen>(screenFromLocation);
  const [query, setQuery] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState<string[]>([]);
  const [taskFilter, setTaskFilter] = useState('All');
  const current = nav.find((item) => item.id === screen)!;

  const filteredSkills = useMemo(() => skills.filter((item) => item.join(' ').toLowerCase().includes(query.toLowerCase())), [query]);
  const filteredAgents = useMemo(() => agents.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()) || item.skill.includes(query.toLowerCase())), [query]);

  function go(next: Screen) {
    setScreen(next);
    window.history.replaceState({}, '', next === 'overview' ? '/' : `/${next}`);
  }

  useEffect(() => {
    const syncScreen = () => setScreen(screenFromLocation());
    window.addEventListener('popstate', syncScreen);
    return () => window.removeEventListener('popstate', syncScreen);
  }, []);

  function sendChat(event: FormEvent) {
    event.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    setChatMessages((messages) => [...messages, trimmed]);
    setChatInput('');
  }

  if (screen === 'ide') {
    return (
      <Suspense fallback={<div className="ide-boot" role="status" aria-live="polite"><span className="ide-boot-mark"><Box size={18} /></span><p>Loading Matrix IDE…</p></div>}>
        <MatrixIDE onExit={() => go('overview')} />
      </Suspense>
    );
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand-lockup"><div className="radar-mark" aria-hidden="true"><CommandPromptMark /></div><div><strong>RADAR<span>MATRIX</span></strong><small>OPERATING ENVIRONMENT</small></div></div>
      <div className="workspace-card"><div className="status-ring" /><div><small>WORKSPACE</small><strong>RADARCharts / Demo</strong></div><span><ChevronDown size={14} /></span></div>
      <nav>{(['Workspace', 'System', 'Future surfaces'] as const).map((group) => <div className="nav-group" key={group}><p>{group}</p>{nav.filter((item) => item.group === group).map((item) => <button key={item.id} className={screen === item.id ? 'nav-item active' : 'nav-item'} onClick={() => go(item.id)}><b><item.icon size={16} strokeWidth={1.5} /></b><span>{item.label}</span>{item.id === 'tasks' && <em>03</em>}</button>)}</div>)}</nav>
      <div className="sidebar-foot"><div className="truth-note"><Badge tone="gold">DEMO MODE</Badge><p>Local presentation data only. No live agents, model, memory or integrations are attached.</p></div><div className="profile"><div className="avatar">RM</div><div><strong>RADARCharts</strong><small>Owner workspace</small></div><span><MoreHorizontal size={16} /></span></div></div>
    </aside>

    <main className="main-content">
      <header className="topbar"><div className="crumb"><span>RADARMatrix</span><b>/</b><strong>{current.label}</strong></div><div className="top-actions"><span className="quiet-status"><i /> Local prototype</span><button className="top-icon" aria-label="Notifications"><Bell size={16} /><sup>3</sup></button><button className="top-icon" aria-label="Help"><HelpCircle size={16} /></button></div></header>
      <div className="content">
        {screen === 'overview' && <Overview go={go} />}
        {screen === 'chat' && <Chat input={chatInput} setInput={setChatInput} messages={chatMessages} onSubmit={sendChat} />}
        {screen === 'agents' && <Directory title="Agent Network" eyebrow="RADAR AGENT NETWORK" description="Specialist profiles and delegated capabilities. Routing is plan-only in this prototype." search={query} setSearch={setQuery} items={filteredAgents.map((agent) => <AgentCard key={agent.code} agent={agent} />)} />}
        {screen === 'skills' && <Directory title="Skills Library" eyebrow="NATIVE SKILL ENGINE" description="The Vibe Queue registry is presented as a discoverable local catalog." search={query} setSearch={setQuery} items={filteredSkills.map((skill) => <SkillCard key={skill[0]} skill={skill} />)} />}
        {screen === 'knowledge' && <Knowledge />}
        {screen === 'tasks' && <Tasks filter={taskFilter} setFilter={setTaskFilter} />}
        {screen === 'projects' && <ProjectExplorer />}
        {screen === 'connections' && <Connections />}
        {screen === 'control' && <ControlCentre />}
        {future[screen] && <FutureScreen {...future[screen]} />}
      </div>
    </main>
  </div>;
}

function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: ReactNode; description: string; action?: ReactNode }) {
  return <div className="page-header"><div><div className="eyebrow">{eyebrow} <span>·</span> <b>LOCAL PROTOTYPE</b></div><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}

function Overview({ go }: { go: (s: Screen) => void }) {
  const modules = [['RADAR Intelligence', 'Workspace context and signal layer', 'Planned', 'gold'], ['RADAR Agent Network', 'Six local specialist profiles', 'Implemented', 'green'], ['RADAR Chat', 'Conversation and plan preview', 'Implemented', 'green'], ['RADAR Operator Screen', 'Approval-aware operator surface', 'Planned', 'gold'], ['RADAR Cloud Computer', 'No connected execution host', 'Unavailable', 'red'], ['RADAR IDE', 'Editor, explorer and terminal', 'Implemented', 'green'], ['RADAR Halo OS', 'Ambient operating layer', 'Planned', 'gold']];
  return <>
    <section className="neural-hero">
      <div className="neural-hero-copy">
        <div className="eyebrow">NEURAL OPERATING ENVIRONMENT <span>·</span> <b>LOCAL PROTOTYPE</b></div>
        <h1>Select a <em>neural node</em></h1>
        <p>Glowing points on the brain mesh open RADARMatrix modules. No live agents or external systems are attached.</p>
      </div>
      <NeuralBrain go={go} />
      <p className="neural-instruction">SELECT A NEURAL NODE TO OPEN A MODULE</p>
    </section>
    <div className="notice"><span><Info size={13} /></span><div><strong>Prototype boundary</strong><p>All data on this screen is local demonstration data. Nothing here dispatches an agent, calls a model, persists memory or changes an external system.</p></div><button onClick={() => go('connections')}>Review status <ArrowRight size={13} /></button></div>
    <section className="metric-grid"><Metric label="ACTIVE MODULES" value="03" detail="of 07 represented" tone="gold" /><Metric label="DEMO TASKS" value="03" detail="local records only" tone="violet" /><Metric label="SPECIALISTS" value="06" detail="plan-only directory" tone="blue" /><Metric label="CONNECTIONS" value="00" detail="none attached" tone="red" /></section>
    <div className="overview-grid"><section className="panel"><PanelHeading title="Architecture status" kicker="SEVEN PARTS" /><div className="module-list">{modules.map(([name, detail, status, tone]) => <div className="module-row" key={name}><span className={`module-icon ${tone}`}><Box size={15} /></span><div><strong>{name}</strong><small>{detail}</small></div><Badge tone={tone}>{status}</Badge></div>)}</div></section><section className="panel"><PanelHeading title="Recent activity" kicker="DEMO RECORDS" /><div className="activity-list"><Activity code="RM" title="Prototype baseline verified" detail="main · 93c1dc18" time="today" /><Activity code="AI" title="Route plan preview opened" detail="Web Engineer · plan-only" time="2h" /><Activity code="KN" title="Workspace memory inspected" detail="persistence unavailable" time="yesterday" /></div><button className="panel-link" onClick={() => go('tasks')}>Open task centre <span><ArrowRight size={13} /></span></button></section></div>
    <section className="panel architecture-panel"><PanelHeading title="Operating model" kicker="AUTHORITY FIRST" /><div className="flow"><FlowItem n="01" label="Request" /><b><ArrowRight size={13} /></b><FlowItem n="02" label="Route" /><b><ArrowRight size={13} /></b><FlowItem n="03" label="Approve" muted /><b><ArrowRight size={13} /></b><FlowItem n="04" label="Execute" muted /><b><ArrowRight size={13} /></b><FlowItem n="05" label="Audit" muted /></div><p className="caption">The prototype exposes request and route preview only. Approval, execution and audit are future contracts—not simulated activity.</p></section>
  </>;
}

function Chat({ input, setInput, messages, onSubmit }: { input: string; setInput: (v: string) => void; messages: string[]; onSubmit: (e: FormEvent) => void }) {
  return <><PageHeader eyebrow="RADAR CHAT" title={<>Think in <em>context.</em></>} description="A conversation surface with a visible plan preview. Model responses are not connected in this prototype." action={<Badge tone="violet">DEMO RESPONSE ONLY</Badge>} /><div className="chat-layout"><section className="panel chat-panel"><div className="chat-head"><div><strong>RADAR Chat</strong><small>Workspace: RADARCharts / Demo</small></div><Badge tone="red">MODEL OFFLINE</Badge></div><div className="conversation"><div className="message radar"><span className="message-avatar">R</span><div><small>RADAR · demonstration</small><p>What would you like to move through the Vibe Queue today?</p></div></div>{messages.map((message, index) => <div className="message user" key={`${message}-${index}`}><span className="message-avatar">RM</span><div><small>RADARCharts · local input</small><p>{message}</p></div></div>)}{messages.length > 0 && <div className="message radar"><span className="message-avatar">R</span><div><small>RADAR · demonstration</small><p>I can preview a route, but I cannot execute it or call a live model from this interface.</p></div></div>}</div><form className="chat-input" onSubmit={onSubmit}><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Describe an outcome to preview a route…" maxLength={4000} /><button type="submit">Send <span><ArrowUpRight size={13} /></span></button></form></section><aside className="panel plan-panel"><PanelHeading title="Plan preview" kicker="PLAN-ONLY" /><div className="plan-empty"><div><Sparkles size={26} /></div><strong>{messages.length ? 'Route preview ready' : 'Your route will appear here'}</strong><p>Routing is deterministic and bounded to two specialists. No model, worker or external tool is attached.</p></div><div className="plan-rule"><span>Execution state</span><Badge tone="gold">PLAN_ONLY</Badge></div></aside></div></>;
}

function Directory({ title, eyebrow, description, search, setSearch, items }: { title: string; eyebrow: string; description: string; search: string; setSearch: (v: string) => void; items: ReactNode[] }) {
  return <><PageHeader eyebrow={eyebrow} title={title} description={description} /><div className="toolbar"><div className="search"><span><Search size={16} /></span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search registry…" /></div><span className="result-count">{items.length} records</span></div><div className="card-grid">{items.length ? items : <div className="empty panel">No local records match that search.</div>}</div></>;
}
function AgentCard({ agent }: { agent: typeof agents[number] }) { return <article className="agent-card panel"><div className="card-top"><div className={`agent-avatar ${agent.tone}`}>{agent.code.slice(0, 2)}</div><Badge tone={agent.tone}>{agent.status}</Badge></div><h3>{agent.name}</h3><p>{agent.role}</p><div className="card-meta"><span>{agent.code}</span><span>{agent.skill}</span></div><button className="card-link">View profile <span><ArrowUpRight size={13} /></span></button></article>; }
function SkillCard({ skill }: { skill: string[] }) { return <article className="skill-card panel"><div className="card-top"><Badge tone="gold">SKILL</Badge><span className="skill-code">VQ / LOCAL</span></div><h3>{skill[1]}</h3><p>{skill[2]}</p><div className="card-meta"><span>{skill[0]}</span><span>{skill[3]}</span></div><button className="card-link">Inspect association <span><ArrowUpRight size={13} /></span></button></article>; }
function Knowledge() { return <><PageHeader eyebrow="KNOWLEDGE CENTRE" title={<>Context with <em>provenance.</em></>} description="Workspace context, decisions and reference records—without claiming durable persistence." /><div className="notice muted-notice"><span><Info size={13} /></span><div><strong>Persistence is unavailable</strong><p>This screen presents local examples only. No durable memory layer, database or vector store is connected.</p></div><Badge tone="red">NOT PERSISTED</Badge></div><div className="knowledge-grid"><InfoPanel title="Workspace context" kicker="DEMO RECORD"><div className="context-lines"><p><span>Workspace</span><strong>RADARCharts / Demo</strong></p><p><span>Scope</span><strong>Owner workspace</strong></p><p><span>Source</span><strong>Local fixture</strong></p></div></InfoPanel><InfoPanel title="Decision records" kicker="0 SAVED"><div className="empty-state"><b><Database size={26} /></b><strong>No durable decisions</strong><p>Decision records will appear when a real storage contract exists.</p></div></InfoPanel><InfoPanel title="Memory categories" kicker="LOCAL INDEX"><div className="tag-cloud"><Badge tone="blue">Workspace context</Badge><Badge tone="violet">Reference</Badge><Badge tone="gold">Decisions</Badge><Badge tone="neutral">Agent notes</Badge></div></InfoPanel></div></>; }
function Tasks({ filter, setFilter }: { filter: string; setFilter: (v: string) => void }) { const tasks = [['RM-031', 'Review the Matrix boundary contract', 'Approval pending', 'Review'], ['RM-030', 'Preview a web implementation route', 'Plan only', 'Plan'], ['RM-029', 'Inspect workspace context', 'Unavailable', 'Blocked']]; const shown = filter === 'All' ? tasks : tasks.filter((task) => task[3] === filter); return <><PageHeader eyebrow="TASK CENTRE" title={<>Work, with <em>gates.</em></>} description="Planning, approval and execution states are presented as demo records only." action={<Badge tone="gold">DEMO RECORDS ONLY</Badge>} /><div className="task-summary"><Metric label="PLANNING" value="02" detail="preview states" tone="violet" /><Metric label="APPROVAL" value="01" detail="human gate" tone="gold" /><Metric label="EXECUTION" value="00" detail="not available" tone="red" /><Metric label="AUDIT" value="00" detail="no persistence" tone="blue" /></div><div className="filter-row">{['All', 'Plan', 'Review', 'Blocked'].map((value) => <button className={filter === value ? 'filter active' : 'filter'} key={value} onClick={() => setFilter(value)}>{value}</button>)}</div><section className="panel task-table"><div className="task-head"><span>Task</span><span>State</span><span>Record</span></div>{shown.map((task) => <div className="task-row" key={task[0]}><div><small>{task[0]}</small><strong>{task[1]}</strong></div><Badge tone={task[3] === 'Blocked' ? 'red' : task[3] === 'Review' ? 'gold' : 'violet'}>{task[2]}</Badge><span className="demo-label">LOCAL DEMO</span></div>)}</section></>; }
function Connections() { const rows = [['GitHub', 'Repository connector', 'Unavailable', 'No app connection'], ['Cloudflare', 'Staging Worker target', 'Unavailable', 'Account not attached to UI'], ['Model provider', 'Conversation responses', 'Unavailable', 'No live model'], ['MCP gateway', 'Tool contracts', 'Planned', 'Existing backend preserved'], ['Storage', 'Memory and decisions', 'Unavailable', 'No database or vector store'], ['Browser / execution', 'Operator actions', 'Unavailable', 'No takeover or terminal']]; return <><PageHeader eyebrow="SYSTEM CONNECTIONS" title={<>Know what is <em>real.</em></>} description="Connection states are explicit and never fabricated by the prototype." /><section className="panel connections"><PanelHeading title="Provider status" kicker="READ-ONLY VIEW" />{rows.map((row) => <div className="connection-row" key={row[0]}><div className="connection-icon"><Cable size={15} /></div><div><strong>{row[0]}</strong><small>{row[1]}</small></div><Badge tone={row[2] === 'Unavailable' ? 'red' : row[2] === 'Planned' ? 'gold' : 'green'}>{row[2]}</Badge><span>{row[3]}</span><button onClick={() => window.alert(`${row[0]} is not connected in this prototype.`)}>Details</button></div>)}</section><div className="settings-note"><span><Cable size={14} /></span><p>These controls inspect local truth only. They do not initiate OAuth, create credentials, change account security or connect external systems.</p></div></>; }
type OverviewData = {
  organisation: { name: string; brand: string; system: string };
  agents: { total: number; active: number; ready: number; planned: number; byStatus: Record<string, number> };
  departments: { total: number; catalogued: number };
  projects: { total: number; registered: number };
  skills: { total: number };
  integrations: { total: number; operational: number };
  tasks: { configured: boolean; total?: number; byStatus?: Record<string, number>; reason?: string };
};
type TasksData = {
  available: boolean;
  reason?: string;
  summary: { total: number; byStatus: Record<string, number> } | null;
  tasks: { id: string; kind: string; status: string; priority: string; agentId: string | null }[];
  deadLetters: { id: string; lastError: { message: string } | null }[];
  awaitingApproval: { id: string; resultRecorded: boolean }[];
};
type ExtensionsData = { total: number; extensions: { id: string; name: string; lifecycle: string; note: string }[] };

/** Control Centre: live read-only system state from the admin API. No demo data. */
function ControlCentre() {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [tasks, setTasks] = useState<TasksData | null>(null);
  const [extensions, setExtensions] = useState<ExtensionsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [ov, ts, ex] = await Promise.all([
          fetch('/api/admin/overview').then((r) => r.json()),
          fetch('/api/admin/tasks').then((r) => r.json()),
          fetch('/api/admin/extensions').then((r) => r.json()),
        ]);
        if (cancelled) return;
        if (!ov.success || !ts.success || !ex.success) throw new Error('API returned an error');
        setOverview(ov.data);
        setTasks(ts.data);
        setExtensions(ex.data);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Control centre API unavailable');
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  if (error) {
    return <><PageHeader eyebrow="CONTROL CENTRE" title={<>Live <em>system state.</em></>} description="Read-only view of actual RADARMatrix state." action={<Badge tone="red">API UNAVAILABLE</Badge>} />
      <div className="notice"><span>i</span><div><strong>Control centre API is unreachable</strong><p>The admin API could not be reached ({error}). Start the RADARMatrix server to see live organisation, task and extension state. Nothing on this screen is fabricated.</p></div></div></>;
  }
  if (!overview || !tasks || !extensions) {
    return <><PageHeader eyebrow="CONTROL CENTRE" title={<>Live <em>system state.</em></>} description="Read-only view of actual RADARMatrix state." /><div className="empty panel">Loading live system state…</div></>;
  }

  const taskCounts = tasks.summary?.byStatus || {};
  return <><PageHeader eyebrow="CONTROL CENTRE" title={<>Live <em>system state.</em></>} description={`${overview.organisation.name} · ${overview.organisation.brand} · ${overview.organisation.system}. Read-only; actual repository and queue state only.`} action={<Badge tone="green">LIVE API DATA</Badge>} />
    <section className="metric-grid">
      <Metric label="AGENTS" value={String(overview.agents.total)} detail={`${overview.agents.planned} planned · ${overview.agents.active} active`} tone="blue" />
      <Metric label="DEPARTMENTS" value={String(overview.departments.total)} detail={`${overview.departments.catalogued} catalogued`} tone="violet" />
      <Metric label="PROJECTS" value={String(overview.projects.total)} detail={`${overview.projects.registered} registered`} tone="gold" />
      <Metric label="TASKS" value={String(tasks.summary?.total ?? 0)} detail={tasks.available ? `${taskCounts.QUEUED || 0} queued · ${taskCounts.RUNNING || 0} running` : 'queue not configured'} tone={tasks.available ? 'green' : 'red'} />
    </section>
    <section className="metric-grid">
      <Metric label="SKILLS" value={String(overview.skills.total)} detail="registered in canonical catalogue" tone="violet" />
      <Metric label="INTEGRATIONS" value={String(overview.integrations.total)} detail={`${overview.integrations.operational} operationally verified`} tone={overview.integrations.operational > 0 ? 'green' : 'red'} />
      <Metric label="TASK QUEUE" value={tasks.available ? 'READY' : 'OFF'} detail={tasks.available ? 'persistent queue available' : 'queue not configured'} tone={tasks.available ? 'green' : 'red'} />
      <Metric label="EXTENSIONS" value={String(extensions.extensions.length)} detail="lifecycle registry records" tone="blue" />
    </section>
    <div className="overview-grid">
      <section className="panel"><PanelHeading title="Task observatory" kicker="REAL QUEUE STATE" />
        {!tasks.available && <div className="empty-state"><b><Database size={26} /></b><strong>Task queue not configured</strong><p>Set RADARMATRIX_TASK_QUEUE_PATH on the server to enable the durable queue observatory.</p></div>}
        {tasks.available && <div className="activity-list">{tasks.tasks.length === 0 && <p className="caption">Queue is configured and empty.</p>}{tasks.tasks.map((task) => <Activity key={task.id} code={task.priority} title={task.kind} detail={`${task.status}${task.agentId ? ` · ${task.agentId}` : ''}`} time={task.id.slice(0, 13)} />)}</div>}
        {tasks.awaitingApproval.length > 0 && <p className="caption">{tasks.awaitingApproval.length} task(s) awaiting authorised approval.</p>}
        {tasks.deadLetters.length > 0 && <p className="caption">{tasks.deadLetters.length} task(s) in the dead-letter queue.</p>}
      </section>
      <section className="panel"><PanelHeading title="Extension registry" kicker="CONTROLLED LIFECYCLE" /><div className="module-list">{extensions.extensions.map((ext) => <div className="module-row" key={ext.id}><span className="module-icon gold"><Box size={15} /></span><div><strong>{ext.name}</strong><small>{ext.note}</small></div><Badge tone={ext.lifecycle === 'INSTALLED' ? 'green' : 'gold'}>{ext.lifecycle}</Badge></div>)}</div></section>
    </div>
    <MailIdentityPanel />
    <section className="panel architecture-panel"><PanelHeading title="Truthfulness" kicker="NO FABRICATION" /><p className="caption">This screen renders live responses from /api/admin/overview, /api/admin/tasks and /api/admin/extensions. Agent, project, department, skills, integration and task counts come from canonical registries and the durable task queue — not from local demonstration data. The email identity panel reports verified Cloudflare routing separately from mailbox and outbound-send capability.</p></section>
  </>;
}
function MailIdentityPanel() {
  return <section className="panel architecture-panel">
    <PanelHeading title="Founder communications" kicker="CLOUDFLARE EMAIL ROUTING" />
    <div className="module-row">
      <span className="module-icon green"><Bell size={15} /></span>
      <div><strong>matrix@radarcharts.net</strong><small>Assigned to RADARMatrix Control Centre · inbound forwarding rule enabled</small></div>
      <Badge tone="green">ROUTE ACTIVE</Badge>
    </div>
    <div className="context-lines">
      <p><span>Forwarding destination</span><strong>mailradarcharts@gmail.com</strong></p>
      <p><span>Delivery test</span><strong>Not yet confirmed</strong></p>
      <p><span>Standalone mailbox</span><strong>Not provisioned</strong></p>
      <p><span>Outbound sending</span><strong>Not configured</strong></p>
    </div>
    <p className="caption">Cloudflare has an active inbound route to the account's verified destination. This address is an alias, not a hosted mailbox. Outbound mail must be configured and authenticated separately before the system can send as matrix@radarcharts.net.</p>
  </section>;
}

function FutureScreen({ title, description, status }: { title: string; description: string; status: Status }) { return <><PageHeader eyebrow="FUTURE MODULE SURFACE" title={<>{title} <em>preview.</em></>} description={description} /><div className="future-hero panel"><div className="future-symbol"><Orbit size={38} /></div><Badge tone={status === 'Unavailable' ? 'red' : 'gold'}>{status}</Badge><h2>This surface is not operational yet.</h2><p>RADARMatrix keeps unfinished capabilities visible without presenting a simulated terminal, live agent, authenticated browser or connected operating system.</p><div className="future-line"><span>Implementation status</span><strong>{status}</strong></div></div></>; }
function Metric({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: string }) { return <div className="metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small><i className={tone} /></div>; }
function PanelHeading({ title, kicker }: { title: string; kicker: string }) { return <div className="panel-heading"><h2>{title}</h2><span>{kicker}</span></div>; }
function InfoPanel({ title, kicker, children }: { title: string; kicker: string; children: ReactNode }) { return <section className="panel"><PanelHeading title={title} kicker={kicker} />{children}</section>; }
function Activity({ code, title, detail, time }: { code: string; title: string; detail: string; time: string }) { return <div className="activity"><span>{code}</span><div><strong>{title}</strong><small>{detail}</small></div><time>{time}</time></div>; }
function FlowItem({ n, label, muted = false }: { n: string; label: string; muted?: boolean }) { return <div className={`flow-item ${muted ? 'muted' : ''}`}><small>{n}</small><strong>{label}</strong></div>; }
export { App };
