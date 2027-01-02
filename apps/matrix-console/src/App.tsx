import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import NeuralBrain from './components/neural-core/NeuralBrain3D';
import { neuralBrainConfig } from './components/neural-core/neuralBrainConfig';
import { neuralNodeLayout } from './components/neural-core/NeuralNodeRegistry';
import type { NeuralScreenId } from './components/neural-core/NeuralNodeRegistry';
import { NeuralModulePanel } from './components/neural-core/NeuralModulePanel';
import { HaloDesktop } from './HaloDesktop';
import { ShortsDashboard } from './ShortsDashboard';
import { api } from './api';
import type { ApiAgent, ApiComposioStatus, ApiComposioToolkit, ApiConnection, ApiCue, ApiHealth, ApiLiveCheck, ApiQueue, ApiSkill, ApiBrainStatus, ApiProviderRecord, ApiExecutionManifestEntry } from './api';
import { IconArrow, IconConnections, IconInfo, IconOperator, IconSearch, IconSend, IconSpark } from './components/neural-core/MatrixIcons';
import { CommandPromptMark } from './CommandPromptMark';
import './components/neural-core/neural-core.css';
import './components/neural-core/composio-connections.css';
import './components/neural-core/neural-brain-3d.css';

// The IDE carries CodeMirror 6 (~600 kB). It is a separate surface, so it is
// code-split: the console shell must not pay for the editor on first paint.
const MatrixIDE = lazy(() => import('./ide/MatrixIDE').then((module) => ({ default: module.MatrixIDE })));

type Screen = NeuralScreenId;
type Status = 'Implemented' | 'Connected' | 'Planned' | 'Unavailable' | 'Demo only';

const nav: { id: Screen; label: string; group: string }[] = [
  { id: 'overview', label: 'Overview', group: 'Workspace' },
  { id: 'chat', label: 'RADAR Chat', group: 'Workspace' },
  { id: 'agents', label: 'Agent Network', group: 'Workspace' },
  { id: 'skills', label: 'Skills Library', group: 'Workspace' },
  { id: 'knowledge', label: 'Knowledge Centre', group: 'Workspace' },
  { id: 'tasks', label: 'Task Centre', group: 'Workspace' },
  { id: 'shorts', label: 'Naruto Shorts', group: 'Workspace' },
  { id: 'ide', label: 'Matrix IDE', group: 'Workspace' },
  { id: 'connections', label: 'Connections', group: 'System' },
  { id: 'operator', label: 'Operator Screen', group: 'Future surfaces' },
  { id: 'cloud', label: 'Cloud Computer', group: 'Future surfaces' },
  { id: 'halo', label: 'Halo OS', group: 'Future surfaces' },
];

const neuralModuleNodes = nav.map(({ id, label }) => ({ id, label }));

const future: Record<string, { title: string; description: string; status: Status }> = {
  operator: { title: 'Operator Screen', description: 'A future surface for approval-aware operator workflows.', status: 'Planned' },
  cloud: { title: 'Cloud Computer', description: 'No connected remote computer or terminal is exposed by this deployment.', status: 'Unavailable' },
  halo: { title: 'Halo OS', description: 'Halo OS desktop shell, local window state, PWA install guidance and route launchers.', status: 'Implemented' },
};

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

/** Resolve the active module from the URL so surfaces are deep-linkable.
 *  `/` is the neural console home (brain only); `/<screen>` opens that
 *  module's floating panel directly. */
function screenFromLocation(): Screen | null {
  const queryScreen = new URLSearchParams(window.location.search).get('screen');
  if (queryScreen === 'halo') return 'halo';
  const segment = window.location.pathname.replace(/^\/+|\.+$/g, '').split('/')[0];
  return (nav.some((item) => item.id === segment) ? segment : null) as Screen | null;
}

interface LiveState {
  health: ApiHealth | null;
  agents: ApiAgent[];
  skills: ApiSkill[];
  cues: ApiCue[];
  connections: ApiConnection[];
  queue: ApiQueue | null;
  liveChecks: ApiLiveCheck[];
  loading: boolean;
  error: string | null;
}

function App() {
  const [activeScreen, setActiveScreen] = useState<Screen | null>(screenFromLocation);
  const [focusedScreen, setFocusedScreen] = useState<Screen | null>(null);
  const [zoomActive, setZoomActive] = useState(false);
  const [zoomTarget, setZoomTarget] = useState<{ x: number; y: number } | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'assistant'; content: string; meta?: string }[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [taskFilter, setTaskFilter] = useState('All');
  const [live, setLive] = useState<LiveState>({ health: null, agents: [], skills: [], cues: [], connections: [], queue: null, liveChecks: [], loading: true, error: null });
  const current = activeScreen ? nav.find((item) => item.id === activeScreen)! : null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [health, agents, skills, knowledge, connections, queue, liveConnections] = await Promise.all([
        api.health(), api.agents(), api.skills(), api.knowledge(), api.connections(), api.queue(), api.liveConnections(),
      ]);
      if (cancelled) return;
      const firstError = [health, agents, skills, knowledge, connections].find((r) => !r.ok)?.error;
      setLive({
        health: health.ok ? health.data! : null,
        agents: agents.ok ? agents.data!.agents : [],
        skills: skills.ok ? skills.data!.skills : [],
        cues: knowledge.ok ? knowledge.data!.cues : [],
        connections: connections.ok ? connections.data!.records : [],
        queue: queue.ok ? queue.data! : null,
        liveChecks: liveConnections.ok ? liveConnections.data!.checks : [],
        loading: false,
        error: firstError ? `${firstError.code}: ${firstError.message}` : null,
      });
    })();
    return () => { cancelled = true; };
  }, []);

  const filteredSkills = useMemo(
    () => live.skills.filter((item) => `${item.id} ${item.name}`.toLowerCase().includes(query.toLowerCase())),
    [live.skills, query],
  );
  const filteredAgents = useMemo(
    () => live.agents.filter((item) => `${item.name} ${item.id} ${item.domain}`.toLowerCase().includes(query.toLowerCase())),
    [live.agents, query],
  );

  function go(next: Screen | null) {
    setActiveScreen(next);
    setFocusedScreen(null);
    setZoomActive(false);
    setZoomTarget(null);
    setProfileOpen(false);
    window.history.replaceState({}, '', next ? `/${next}` : '/');
  }

  /** Two-stage node interaction: first click reveals the region name and
   *  pans the camera to the electrode, the second click runs the lecture-style
   *  zoom and then opens the portal. */
  function selectNode(id: Screen) {
    if (focusedScreen === id) {
      setZoomActive(true);
      setProfileOpen(false);
      return;
    }
    setFocusedScreen(id);
    setZoomActive(false);
    setZoomTarget(null);
    setProfileOpen(false);
  }

  function closePanel() {
    const closed = activeScreen;
    go(null);
    if (closed) {
      requestAnimationFrame(() => document.getElementById(`neural-node-${closed}`)?.focus());
    }
  }

  useEffect(() => {
    const syncScreen = () => setActiveScreen(screenFromLocation());
    window.addEventListener('popstate', syncScreen);
    return () => window.removeEventListener('popstate', syncScreen);
  }, []);

  async function sendChat(event: FormEvent) {
    event.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed || chatBusy) return;
    const history = chatMessages.map((m) => ({ role: m.role, content: m.content }));
    setChatMessages((messages) => [...messages, { role: 'user', content: trimmed }]);
    setChatInput('');
    setChatBusy(true);
    const result = await api.chat(trimmed, history);
    setChatBusy(false);
    if (result.ok && result.data?.reply) {
      setChatMessages((messages) => [...messages, {
        role: 'assistant',
        content: result.data!.reply!,
        meta: `${result.data!.providerId || 'unknown'} · ${result.data!.model || 'unknown'} · ${result.data!.latencyMs || 0}ms`,
      }]);
    } else if (result.ok && result.data?.status === 'AWAITING_APPROVAL') {
      setChatMessages((messages) => [...messages, {
        role: 'assistant',
        content: 'Founder approval is required before this action can execute. No external action was performed.',
        meta: 'APPROVAL_REQUIRED',
      }]);
    } else {
      setChatMessages((messages) => [...messages, {
        role: 'assistant',
        content: `Model unavailable: ${result.error?.message || 'no provider answered'}. The request was not answered — nothing was fabricated.`,
        meta: result.error?.code,
      }]);
    }
  }

  if (activeScreen === 'halo') {
    return <HaloDesktop renderRoute={(screen, navigate) => {
      switch (screen as Screen) {
        case 'chat':
          return <Chat input={chatInput} setInput={setChatInput} messages={chatMessages} onSubmit={sendChat} busy={chatBusy} live={live} />;
        case 'agents':
          return <Directory title="Agent Network" eyebrow="RADAR AGENT NETWORK" description="Live agent registry from the Matrix API." search={query} setSearch={setQuery} items={filteredAgents.map((agent) => <AgentCard key={agent.id} agent={agent} />)} />;
        case 'skills':
          return <><QueuePack queue={live.queue} /><Directory title="Skills Library" eyebrow="NATIVE SKILL ENGINE" description="Registered skills and manifest integrity." search={query} setSearch={setQuery} items={filteredSkills.map((skill) => <SkillCard key={skill.id} skill={skill} />)} /></>;
        case 'knowledge':
          return <Knowledge cues={live.cues} />;
        case 'connections':
          return <Connections records={live.connections} health={live.health} liveChecks={live.liveChecks} />;
        case 'overview':
          return <Overview go={(next) => navigate(next)} live={live} />;
        case 'tasks':
          return <Tasks filter={taskFilter} setFilter={setTaskFilter} />;
        case 'shorts':
          return <ShortsDashboard />;
        case 'ide':
          return <Suspense fallback={<div className="ide-boot" role="status">Loading Matrix IDE…</div>}><MatrixIDEWorkspace embedded onExit={() => navigate('chat')} /></Suspense>;
        default:
          return <FutureScreen {...(future[screen] || { title: screen, description: 'This Halo application is not registered yet.', status: 'Planned' as Status })} />;
      }
    }} />;
  }

  if (activeScreen === 'ide') {
    return (
      <Suspense fallback={<div className="ide-boot" role="status" aria-live="polite"><span className="ide-boot-mark"><IconSpark size={22} /></span><p>Loading Matrix IDE…</p></div>}>
        <MatrixIDEWorkspace onExit={closePanel} />
      </Suspense>
    );
  }

  const connected = Boolean(live.health?.ok);

  return <div className="neural-console">
    <div className={`neural-brain-field${activeScreen ? ' is-immersed' : ''}`}>
      <NeuralBrain
        {...neuralBrainConfig}
        zoomActive={zoomActive}
        zoomTarget={zoomTarget}
        onZoomComplete={() => { if (focusedScreen) go(focusedScreen); }}
        onBackgroundClick={() => { setFocusedScreen(null); setZoomActive(false); setZoomTarget(null); }}
        moduleNodes={neuralModuleNodes}
        activeModuleId={focusedScreen ?? activeScreen}
        onModuleSelect={(id) => selectNode(id as Screen)}
      />
    </div>

    <header className="neural-topbar">
      <button className="neural-command-mark" type="button" aria-label="RADARMatrix command prompt" onClick={() => go(null)}>
        <CommandPromptMark size={26} />
      </button>
      <div className="neural-profile-wrap">
        <button className="neural-profile-trigger" type="button" aria-label="Open RADAR profile menu" aria-expanded={profileOpen} onClick={() => setProfileOpen((open) => !open)}>
          <img src="/assets/radar-profile.png" alt="RADAR" />
        </button>
        {profileOpen && <div className="neural-profile-menu" role="menu" aria-label="RADAR profile menu">
          <p className="menu-md menu-title">RADAR</p>
          <p className="menu-md">Settings</p>
          <button role="menuitem" onClick={() => go('halo')}>Halo OS settings</button>
          <button role="menuitem" onClick={() => go('ide')}>Matrix IDE</button>
          <p className="menu-md">Extensions</p>
          <button role="menuitem" onClick={() => go('skills')}>Skills library</button>
          <button role="menuitem" onClick={() => go('agents')}>Agent network</button>
          <p className="menu-md">Integrations</p>
          <button role="menuitem" onClick={() => go('connections')}>Connections</button>
          <p className="menu-md">Workspace</p>
          <button role="menuitem" onClick={() => go('overview')}>Overview</button>
        </div>}
      </div>
    </header>

    <nav className="neural-accessible-nav" aria-label="Matrix modules">
      {nav.map((item) => {
        const layout = neuralNodeLayout[item.id];
        return <button
          key={item.id}
          id={`neural-node-${item.id}`}
          type="button"
          onClick={() => selectNode(item.id)}
          aria-pressed={focusedScreen === item.id || activeScreen === item.id}
          aria-label={`Open ${item.label}. ${layout.description}`}
        >{item.label}</button>;
      })}
    </nav>

    {current && <NeuralModulePanel
      title={current.label}
      side={neuralNodeLayout[current.id].x > 50 ? 'left' : 'right'}
      onClose={closePanel}
      immersive
    >
      {activeScreen === 'overview' && <Overview go={go} live={live} />}
      {activeScreen === 'chat' && <Chat input={chatInput} setInput={setChatInput} messages={chatMessages} onSubmit={sendChat} busy={chatBusy} live={live} />}
      {activeScreen === 'agents' && <Directory title="Agent Network" eyebrow="RADAR AGENT NETWORK" description="Live agent registry from apps/agent-skills/agent-registry.json." search={query} setSearch={setQuery} items={filteredAgents.map((agent) => <AgentCard key={agent.id} agent={agent} />)} />}
      {activeScreen === 'skills' && <><QueuePack queue={live.queue} /><Directory title="Skills Library" eyebrow="NATIVE SKILL ENGINE" description="Live skill registry with manifest integrity from apps/agent-skills/registry.json." search={query} setSearch={setQuery} items={filteredSkills.map((skill) => <SkillCard key={skill.id} skill={skill} />)} /></>}
      {activeScreen === 'knowledge' && <Knowledge cues={live.cues} />}
      {activeScreen === 'tasks' && <Tasks filter={taskFilter} setFilter={setTaskFilter} />}
      {activeScreen === 'shorts' && <ShortsDashboard />}
      {activeScreen === 'connections' && <Connections records={live.connections} health={live.health} liveChecks={live.liveChecks} />}
      {activeScreen && future[activeScreen] && <FutureScreen {...future[activeScreen]} />}
    </NeuralModulePanel>}

    <footer className="neural-truth">
      <p>RADARMatrix · neural operating environment</p>
    </footer>
  </div>;
}


/** Shared neural environment behind the IDE, using the same renderer and tokens as Matrix home and Halo OS. */
function MatrixIDEWorkspace({ onExit, embedded = false }: { onExit: () => void; embedded?: boolean }) {
  return <div className={`matrix-ide-stage${embedded ? ' is-halo-embedded' : ''}`}>
    <div className="matrix-ide-brain" aria-hidden="true">
      <NeuralBrain {...neuralBrainConfig} brainScale={1.08} nodeBrightness={0.48} lineBrightness={0.34} edgeGlow={0.38} pulseInterval={7.2} pulseBrightness={0.5} backgroundParticleCount={58} />
    </div>
    <MatrixIDE onExit={onExit} />
  </div>;
}

function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: ReactNode; description: string; action?: ReactNode }) {
  return <div className="page-header"><div><div className="eyebrow">{eyebrow} <span>·</span> <b>LIVE</b></div><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}

function Overview({ go, live }: { go: (s: Screen) => void; live: LiveState }) {
  const modules = [
    ['RADAR Intelligence', 'Workspace context and signal layer', 'Planned', 'gold'],
    ['RADAR Agent Network', `${live.agents.length} registered agents`, 'Connected', 'green'],
    ['RADAR Chat', 'Live model via keyless provider catalog', 'Connected', 'green'],
    ['RADAR Operator Screen', 'Approval-aware operator surface', 'Planned', 'gold'],
    ['RADAR Cloud Computer', 'No connected execution host', 'Unavailable', 'red'],
    ['RADAR IDE', 'Editor, explorer and terminal', 'Implemented', 'green'],
    ['RADAR Halo OS', 'Ambient operating layer', 'Implemented', 'green'],
  ];
  return <><PageHeader eyebrow="WORKSPACE OVERVIEW" title={<>The operating <em>surface</em></>} description="Live state from the Matrix API: agents, skills, knowledge and model provider." action={<Badge tone={live.health?.ok ? 'green' : 'red'}>{live.health?.ok ? 'API CONNECTED' : 'API OFFLINE'}</Badge>} />
    <div className="notice"><span><IconInfo size={13} /></span><div><strong>Live connection</strong><p>{live.health?.ok ? `Matrix API is reachable. Memory: ${live.health.memory}. Mutations remain paused; this console reads state and calls the model.` : 'Matrix API is not reachable. Screens show empty state rather than demo data.'}</p></div><button onClick={() => go('connections')}>Review status <IconArrow size={13} /></button></div>
    <section className="metric-grid"><Metric label="AGENTS" value={String(live.agents.length).padStart(2, '0')} detail="registered" tone="gold" /><Metric label="SKILLS" value={String(live.skills.length).padStart(2, '0')} detail="in registry" tone="violet" /><Metric label="KNOWLEDGE" value={String(live.cues.length).padStart(2, '0')} detail="cues indexed" tone="blue" /><Metric label="CONNECTIONS" value={String(live.connections.length).padStart(2, '0')} detail="catalogue records" tone="red" /></section>
    <div className="overview-grid"><section className="panel"><PanelHeading title="Architecture status" kicker="SEVEN PARTS" /><div className="module-list">{modules.map(([name, detail, status, tone]) => <div className="module-row" key={name}><span className={`module-icon ${tone}`}><IconSpark size={14} /></span><div><strong>{name}</strong><small>{detail}</small></div><Badge tone={tone}>{status}</Badge></div>)}</div></section><section className="panel"><PanelHeading title="Live state" kicker="MATRIX API" /><div className="activity-list"><Activity code="API" title={live.health?.ok ? 'Matrix API reachable' : 'Matrix API unreachable'} detail={live.health?.service || 'no response'} time="now" /><Activity code="MD" title="Model provider" detail={live.health?.model || 'unknown'} time="now" /><Activity code="MM" title="Durable memory" detail={live.health?.memory || 'unavailable'} time="now" /></div><button className="panel-link" onClick={() => go('connections')}>Open connections <span><IconArrow size={13} /></span></button></section></div>
    <section className="panel architecture-panel"><PanelHeading title="Operating model" kicker="AUTHORITY FIRST" /><div className="flow"><FlowItem n="01" label="Request" /><b>→</b><FlowItem n="02" label="Route" /><b>→</b><FlowItem n="03" label="Approve" muted /><b>→</b><FlowItem n="04" label="Execute" muted /><b>→</b><FlowItem n="05" label="Audit" muted /></div><p className="caption">The console routes and answers. Approval, execution and audit remain gated contracts — not simulated activity.</p></section>
  </>;
}

function Typewriter({ text }: { text: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(text.length); return; }
    setShown(0);
    const id = window.setInterval(() => {
      setShown((n) => {
        if (n >= text.length) { window.clearInterval(id); return n; }
        return Math.min(text.length, n + 2);
      });
    }, 15);
    return () => window.clearInterval(id);
  }, [text]);
  return <>{text.slice(0, shown)}</>;
}

function Chat({ input, setInput, messages, onSubmit, busy, live }: { input: string; setInput: (v: string) => void; messages: { role: 'user' | 'assistant'; content: string; meta?: string }[]; onSubmit: (e: FormEvent) => void; busy: boolean; live: LiveState }) {
  const lastAssistant = messages.length - 1;
  return <><PageHeader eyebrow="RADAR CHAT" title={<>Think in <em>context.</em></>} description="Grounded in the repository knowledge index, agent registry and skill registry. Answers come from a live model provider." action={<Badge tone={live.health?.ok ? 'green' : 'red'}>{live.health?.ok ? 'MODEL CONNECTED' : 'MODEL OFFLINE'}</Badge>} /><div className="chat-layout"><section className="panel chat-panel"><div className="chat-head"><div><strong>RADAR Chat</strong><small>Workspace: RADARCharts / Matrix</small></div><Badge tone={live.health?.ok ? 'green' : 'red'}>{live.health?.ok ? 'LIVE' : 'OFFLINE'}</Badge></div><div className="conversation"><div className="message radar"><span className="message-avatar">R</span><div><small>RADAR · grounded</small><p>What would you like to move through the Vibe Queue today?</p></div></div>{messages.map((message, index) => <div className={`message ${message.role === 'user' ? 'user' : 'radar'}`} key={`${message.content}-${index}`}><span className="message-avatar">{message.role === 'user' ? 'RM' : 'R'}</span><div><small>{message.role === 'user' ? 'RADARCharts · you' : `RADAR · ${message.meta || 'model'}`}</small><p>{message.role === 'assistant' && index === lastAssistant ? <Typewriter text={message.content} /> : message.content}</p></div></div>)}{busy && <div className="message radar"><span className="message-avatar">R</span><div><small>RADAR · thinking</small><p>…</p></div></div>}</div><form className="chat-input" onSubmit={onSubmit}><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask RADAR anything about the workspace…" maxLength={4000} /><button type="submit" disabled={busy}>{busy ? '…' : <><span>Send</span><IconSend size={14} /></>}</button></form></section><aside className="panel plan-panel"><PanelHeading title="Plan preview" kicker="LIVE ROUTING" /><div className="plan-empty"><div><IconSpark size={26} /></div><strong>{messages.length ? 'Route preview ready' : 'Your route will appear here'}</strong><p>Routing is deterministic and bounded to two specialists. The model answers; it does not execute tools.</p></div><div className="plan-rule"><span>Execution state</span><Badge tone="gold">PLAN_ONLY</Badge></div></aside></div></>;
}

function Directory({ title, eyebrow, description, search, setSearch, items }: { title: string; eyebrow: string; description: string; search: string; setSearch: (v: string) => void; items: ReactNode[] }) {
  return <><PageHeader eyebrow={eyebrow} title={title} description={description} /><div className="toolbar"><div className="search"><span><IconSearch size={15} /></span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search registry…" /></div><span className="result-count">{items.length} records</span></div><div className="card-grid">{items.length ? items : <div className="empty panel">No records match that search.</div>}</div></>;
}
function AgentCard({ agent }: { agent: ApiAgent }) {
  const tone = agent.status === 'PROPOSED' ? 'gold' : agent.status === 'CONFIGURED' ? 'blue' : 'green';
  return <article className="agent-card panel"><div className="card-top"><div className={`agent-avatar ${tone}`}>{agent.name.slice(0, 2).toUpperCase()}</div><Badge tone={tone}>{agent.status}</Badge></div><h3>{agent.name}</h3><p>{agent.mission || agent.description}</p><div className="card-meta"><span>{agent.domain}</span><span>{agent.skills.join(', ')}</span></div><button className="card-link">View profile <span><IconArrow size={13} /></span></button></article>;
}
function SkillCard({ skill }: { skill: ApiSkill }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (content !== null) return;
    setLoading(true);
    const result = await api.skillContent(skill.id);
    setLoading(false);
    if (result.ok && result.data) setContent(result.data.content);
    else setError(result.error?.message || 'Could not load skill content');
  }

  return <article className="skill-card panel">
    <div className="card-top"><Badge tone={skill.validated ? 'green' : 'gold'}>{skill.validated ? 'VALIDATED' : 'UNVALIDATED'}</Badge><span className="skill-code">{skill.bytes ? `${skill.bytes} B` : '—'}</span></div>
    <h3>{skill.name}</h3><p>{skill.file}</p>
    <div className="card-meta"><span>{skill.id}</span><span>{skill.sha256 ? skill.sha256.slice(0, 12) : 'no manifest'}</span></div>
    <button className="card-link" onClick={toggle} aria-expanded={open}>{open ? 'Hide skill' : 'Inspect association'} <span><IconArrow size={13} /></span></button>
    {open && <div className="skill-content">
      {loading && <p className="caption">Loading skill content…</p>}
      {error && <p className="caption">{error}</p>}
      {content !== null && <pre>{content}</pre>}
    </div>}
  </article>;
}
function Knowledge({ cues }: { cues: ApiCue[] }) {
  return <><PageHeader eyebrow="KNOWLEDGE CENTRE" title={<>Context with <em>provenance.</em></>} description="Knowledge cues from apps/agent-skills/knowledge-index.json — the same index the model is grounded in." /><div className="notice muted-notice"><span>i</span><div><strong>{cues.length} cues indexed</strong><p>Each cue is resolvable by id and cited by the model's grounding context.</p></div><Badge tone="green">LIVE</Badge></div><div className="knowledge-grid">{cues.slice(0, 12).map((cue) => <InfoPanel key={cue.id} title={cue.id} kicker={cue.type}><div className="context-lines"><p><span>Summary</span><strong>{cue.summary || '—'}</strong></p><p><span>Use</span><strong>{cue.use || '—'}</strong></p></div></InfoPanel>)}</div></>;
}
function Tasks({ filter, setFilter }: { filter: string; setFilter: (v: string) => void }) {
  const tasks = [['RM-031', 'Review the Matrix boundary contract', 'Approval pending', 'Review'], ['RM-030', 'Preview a web implementation route', 'Plan only', 'Plan'], ['RM-029', 'Inspect workspace context', 'Unavailable', 'Blocked']];
  const shown = filter === 'All' ? tasks : tasks.filter((task) => task[3] === filter);
  return <><PageHeader eyebrow="TASK CENTRE" title={<>Work, with <em>gates.</em></>} description="Planning, approval and execution states. Task records are local until a durable task store is connected." action={<Badge tone="gold">LOCAL RECORDS</Badge>} /><div className="task-summary"><Metric label="PLANNING" value="02" detail="preview states" tone="violet" /><Metric label="APPROVAL" value="01" detail="human gate" tone="gold" /><Metric label="EXECUTION" value="00" detail="not available" tone="red" /><Metric label="AUDIT" value="00" detail="no persistence" tone="blue" /></div><div className="filter-row">{['All', 'Plan', 'Review', 'Blocked'].map((value) => <button className={filter === value ? 'filter active' : 'filter'} key={value} onClick={() => setFilter(value)}>{value}</button>)}</div><section className="panel task-table"><div className="task-head"><span>Task</span><span>State</span><span>Record</span></div>{shown.map((task) => <div className="task-row" key={task[0]}><div><small>{task[0]}</small><strong>{task[1]}</strong></div><Badge tone={task[3] === 'Blocked' ? 'red' : task[3] === 'Review' ? 'gold' : 'violet'}>{task[2]}</Badge><span className="demo-label">LOCAL</span></div>)}</section></>;
}
function QueuePack({ queue }: { queue: ApiQueue | null }) {
  if (!queue) return null;
  return <section className="panel queue-pack">
    <PanelHeading title={queue.name} kicker={`VIBE QUEUE v${queue.version || '?'}`} />
    <p className="caption">{queue.description || 'The full radar-vibe-queue pack the master agent loads.'}</p>
    <div className="queue-stats">
      <span><small>SKILLS</small><strong>{queue.skillCount}</strong></span>
      <span><small>WORKFLOWS</small><strong>{queue.workflowCount}</strong></span>
      <span><small>ROUTER</small><strong>{queue.router || '—'}</strong></span>
    </div>
    <div className="queue-workflows">
      {queue.workflows.map((w) => <div className="queue-workflow" key={w.id}>
        <strong>{w.id}</strong>
        <small>{w.triggers.length ? w.triggers.slice(0, 4).join(' · ') : w.file}</small>
      </div>)}
    </div>
  </section>;
}

function Connections({ records, health, liveChecks }: { records: ApiConnection[]; health: ApiHealth | null; liveChecks: ApiLiveCheck[] }) {
  const [auth, setAuth] = useState<{ configured: boolean; authenticated: boolean; apiKeyConfigured: boolean; ownerEmailConfigured: boolean; sessionExpiresAt: number | null } | null>(null);
  const [composio, setComposio] = useState<ApiComposioStatus | null>(null);
  const [composioConnections, setComposioConnections] = useState<ApiComposioToolkit[]>([]);
  const [composioLoading, setComposioLoading] = useState(true);
  const [composioBusy, setComposioBusy] = useState<string | null>(null);
  const [composioError, setComposioError] = useState<string | null>(null);
  const [connectLink, setConnectLink] = useState<{ toolkit: string; url: string } | null>(null);
  const [brainStatus, setBrainStatus] = useState<ApiBrainStatus | null>(null);
  const [providers, setProviders] = useState<ApiProviderRecord[]>([]);
  const [executionManifest, setExecutionManifest] = useState<ApiExecutionManifestEntry[]>([]);

  const loadComposio = async () => {
    setComposioLoading(true);
    setComposioError(null);
    try {
      const status = await api.composioStatus();
      if (!status.ok || !status.data) throw new Error(status.error?.message || 'Composio status unavailable');
      if (status.data.configured) {
        const initialized = await api.composioInitialize();
        if (!initialized.ok || !initialized.data?.initialized) throw new Error(initialized.error?.message || 'Composio session initialization failed');
        const connections = await api.composioConnections();
        if (!connections.ok || !connections.data) throw new Error(connections.error?.message || 'Composio connection status unavailable');
        setComposioConnections(connections.data.toolkits);
        const refreshedStatus = await api.composioStatus();
        if (!refreshedStatus.ok || !refreshedStatus.data) throw new Error(refreshedStatus.error?.message || 'Composio session status unavailable');
        setComposio(refreshedStatus.data);
      } else {
        setComposio(status.data);
        setComposioConnections([]);
      }
    } catch (err) {
      setComposioError(err instanceof Error ? err.message : 'Composio connection status unavailable');
    } finally {
      setComposioLoading(false);
    }
  };

  useEffect(() => {
    void api.authStatus().then((result) => { if (result.ok && result.data) setAuth(result.data); });
    void loadComposio();
  }, []);

  useEffect(() => {
    void api.brainStatus().then((result) => { if (result.ok && result.data) setBrainStatus(result.data); });
    void api.providers().then((result) => { if (result.ok && result.data) setProviders(result.data.providers); });
    void api.executionManifest().then((result) => { if (result.ok && result.data) setExecutionManifest(result.data.agents); });
  }, []);

  const startComposioConnect = async (toolkit: string) => {
    setComposioBusy(toolkit);
    setComposioError(null);
    setConnectLink(null);
    try {
      const result = await api.composioConnect(toolkit);
      if (!result.ok || !result.data?.redirectUrl) throw new Error(result.error?.message || 'Could not create the authorization link');
      setConnectLink({ toolkit, url: result.data.redirectUrl });
    } catch (err) {
      setComposioError(err instanceof Error ? err.message : 'Composio connection failed');
    } finally {
      setComposioBusy(null);
    }
  };

  return <><PageHeader eyebrow="SYSTEM CONNECTIONS" title={<>Know what is <em>real.</em></>} description="Live integration catalogue and private access controls." />
    <section className="panel connections"><PanelHeading title="Security & Access" kicker="FOUNDER CONTROL" />
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Console admin session</strong><small>HttpOnly, secure, eight-hour browser session</small></div><Badge tone={auth?.authenticated ? 'green' : 'red'}>{auth?.authenticated ? 'ACTIVE' : 'NOT ACTIVE'}</Badge><span>{auth?.sessionExpiresAt ? `Expires ${new Date(auth.sessionExpiresAt * 1000).toLocaleString()}` : 'No session expiry'}</span></div>
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Founder passcode</strong><small>Verified server-side; hash only</small></div><Badge tone={auth?.configured ? 'green' : 'red'}>{auth?.configured ? 'CONFIGURED' : 'NOT CONFIGURED'}</Badge><span>Secret hidden</span></div>
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Machine API key</strong><small>Bearer authentication for external API clients</small></div><Badge tone={auth?.apiKeyConfigured ? 'green' : 'gold'}>{auth?.apiKeyConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}</Badge><span>Key hidden · rotate via secret manager</span></div>
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Founder identity</strong><small>Configured owner email metadata</small></div><Badge tone={auth?.ownerEmailConfigured ? 'green' : 'gold'}>{auth?.ownerEmailConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}</Badge><span>Address hidden</span></div>
      <p className="caption">Secrets are never shown in the Console. Rotate or revoke credentials through the protected service configuration; changes take effect after the API service restarts.</p>
    </section>
    <section className="panel connections composio-connections">
      <PanelHeading title="Composio · Connected apps" kicker="SERVER-SIDE SESSION" />
      <p className="caption">Private founder session. The Composio project key stays on the RADARMatrix API service; this phase exposes read-only tools only.</p>
      {composioLoading && <p className="composio-note">Checking Composio session and account links…</p>}
      {composioError && <p className="composio-error" role="alert">{composioError}</p>}
      {!composioLoading && composio && !composio.configured && <p className="composio-note">COMPOSIO_API_KEY is not configured on the API service. Add it to the backend environment to enable connections.</p>}
      {!composioLoading && composio?.configured && <div className="composio-status-line"><Badge tone={composio.sessionReady ? 'green' : 'gold'}>{composio.sessionReady ? 'SESSION READY' : 'SESSION AVAILABLE'}</Badge><span>Founder scope · read-only · GitHub / Gmail / Cloudflare</span></div>}
      {composio?.configured && <div className="composio-app-list">{['github', 'gmail', 'cloudflare'].map((toolkit) => {
        const item = composioConnections.find((connection) => connection.slug.toLowerCase() === toolkit);
        const connected = item?.connected === true;
        const label = toolkit === 'github' ? 'GitHub' : toolkit === 'gmail' ? 'Gmail' : 'Cloudflare';
        return <div className="composio-app-row" key={toolkit}>
          <div className="composio-app-mark"><IconConnections size={15} /></div>
          <div className="composio-app-copy"><strong>{label}</strong><small>{connected ? `Connected · ${item?.accountStatus || 'active'}` : 'Not connected to this RADARMatrix session'}</small></div>
          <Badge tone={connected ? 'green' : 'gold'}>{connected ? 'CONNECTED' : 'NOT LINKED'}</Badge>
          <button type="button" disabled={composioBusy !== null || connected} onClick={() => void startComposioConnect(toolkit)}>{composioBusy === toolkit ? 'Preparing…' : connected ? 'Connected' : 'Connect'}</button>
        </div>;
      })}</div>}
      {connectLink && <div className="composio-connect-link"><p>Finish authorizing {connectLink.toolkit}:</p><a href={connectLink.url} target="_blank" rel="noreferrer">Continue to {connectLink.toolkit} authorization ↗</a><small>After authorization, return here and refresh the connection status.</small></div>}
      <div className="composio-footer"><button type="button" className="quiet" disabled={composioLoading} onClick={() => void loadComposio()}>Refresh connection status</button></div>
    </section>
    <section className="panel connections"><PanelHeading title="Unified brain" kicker="SHARED RUNTIME" />
      <div className="connection-row"><div className="connection-icon"><IconSpark size={14} /></div><div><strong>Brain status</strong><small>{brainStatus ? `Memory ${brainStatus.memory.records} · queue ${brainStatus.queue.available ? 'available' : 'unavailable'}` : 'v1 status unavailable'}</small></div><Badge tone={brainStatus?.status === 'OPERATIONAL' ? 'green' : 'gold'}>{brainStatus?.status || 'UNKNOWN'}</Badge></div>
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Providers</strong><small>{providers.length} catalogue records · live health only after invocation</small></div><Badge tone={providers.some((provider) => provider.states.reachable === 'REACHABLE') ? 'green' : 'gold'}>{providers.filter((provider) => provider.states.reachable === 'REACHABLE').length} REACHABLE</Badge></div>
      <div className="connection-row"><div className="connection-icon"><IconConnections size={14} /></div><div><strong>Channels</strong><small>{brainStatus?.channels?.items?.length || 0} registered adapters · no green state without live evidence</small></div><Badge tone="gold">UNVERIFIED</Badge></div>
      <div className="connection-row"><div className="connection-icon"><IconOperator size={14} /></div><div><strong>Execution manifest</strong><small>{executionManifest.filter((agent) => agent.operational).length} operational · {executionManifest.length} declared entries</small></div><Badge tone="gold">PLAN_ONLY</Badge></div>
      <p className="caption">Catalogue entries, configured credentials and mocked tests are not production health evidence.</p>
    </section>
    <section className="panel connections"><PanelHeading title="Provider status" kicker="LIVE CATALOGUE" />{liveChecks.length > 0 && <div className="live-checks">{liveChecks.map((c) => <div className="live-check" key={c.id}><strong>{c.id}</strong><Badge tone={c.ok ? 'green' : c.state === 'NOT_CONFIGURED' ? 'gold' : 'red'}>{c.state}</Badge><small>{c.detail}</small></div>)}</div>}{records.map((row) => <div className="connection-row" key={row.id}><div className="connection-icon"><IconConnections size={14} /></div><div><strong>{row.provider}</strong><small>{row.category}</small></div><Badge tone={row.connectionState === 'AVAILABLE' ? 'green' : row.authorizationState === 'AUTHORIZED_VERIFIED' ? 'gold' : 'red'}>{row.connectionState}</Badge><span>{row.authorizationState}</span><button onClick={() => window.alert(`${row.provider}: ${row.authorizationState} / ${row.connectionState}`)}>Details</button></div>)}</section><div className="settings-note"><span><IconConnections size={14} /></span><p>Matrix API: {health?.ok ? `reachable · memory ${health.memory} · model ${health.model}` : 'unreachable'}. Mutations remain paused.</p></div></>;
}

function FutureScreen({ title, description, status }: { title: string; description: string; status: Status }) {
  return <><PageHeader eyebrow="FUTURE MODULE SURFACE" title={<>{title} <em>preview.</em></>} description={description} /><div className="future-hero panel"><div className="future-symbol"><IconOperator size={34} /></div><Badge tone={status === 'Unavailable' ? 'red' : 'gold'}>{status}</Badge><h2>This surface is not operational yet.</h2><p>RADARMatrix keeps unfinished capabilities visible without presenting a simulated terminal, live agent, authenticated browser or connected operating system.</p><div className="future-line"><span>Implementation status</span><strong>{status}</strong></div></div></>;
}
function Metric({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: string }) { return <div className="metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small><i className={tone} /></div>; }
function PanelHeading({ title, kicker }: { title: string; kicker: string }) { return <div className="panel-heading"><h2>{title}</h2><span>{kicker}</span></div>; }
function InfoPanel({ title, kicker, children }: { title: string; kicker: string; children: ReactNode }) { return <section className="panel"><PanelHeading title={title} kicker={kicker} />{children}</section>; }
function Activity({ code, title, detail, time }: { code: string; title: string; detail: string; time: string }) { return <div className="activity"><span>{code}</span><div><strong>{title}</strong><small>{detail}</small></div><time>{time}</time></div>; }
function FlowItem({ n, label, muted = false }: { n: string; label: string; muted?: boolean }) { return <div className={`flow-item ${muted ? 'muted' : ''}`}><small>{n}</small><strong>{label}</strong></div>; }
export { App };