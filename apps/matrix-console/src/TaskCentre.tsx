import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api';
import type { ApiAgent, ApiRuntimeStatus, ApiRuntimeTask } from './api';
import { IconArrow, IconInfo, IconSpark } from './components/neural-core/MatrixIcons';

const STATUS_TONE: Record<string, string> = {
  COMPLETED: 'green',
  RUNNING: 'blue',
  QUEUED: 'gold',
  APPROVAL_WAITING: 'gold',
  RETRYABLE: 'gold',
  FAILED: 'red',
  DEAD_LETTER: 'red',
  CANCELLED: 'red',
  SUSPENDED: 'gold',
};

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

interface TimelineEntry { at: string; label: string; detail: string; tone: string }

function timelineFor(task: ApiRuntimeTask): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const event of task.event_sequence || []) {
    const detailParts: string[] = [];
    for (const key of ['agent_id', 'agentId', 'execution_provider', 'toolName', 'name', 'code', 'message', 'reason', 'passed', 'receipt_id', 'files']) {
      const value = (event as Record<string, unknown>)[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) detailParts.push(`${key}: ${value.length} item(s)`);
      else detailParts.push(`${key}: ${String(value).slice(0, 180)}`);
    }
    if (typeof (event as Record<string, unknown>).text === 'string') {
      detailParts.push(String((event as Record<string, unknown>).text).slice(0, 240));
    }
    const tone = event.type.includes('failed') || event.type === 'execution.error' ? 'red'
      : event.type.includes('completed') || event.type === 'verification.reported' ? 'green'
        : event.type.includes('approval') ? 'gold' : 'blue';
    entries.push({ at: event.at, label: event.type, detail: detailParts.join(' · ') || `#${event.seq}`, tone });
  }
  for (const log of task.lifecycle_log || []) {
    entries.push({ at: log.at, label: `lifecycle:${log.event}`, detail: log.reason ? String(log.reason) : '', tone: 'violet' });
  }
  return entries.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export function TaskCentre({ agents }: { agents: ApiAgent[] }) {
  const [status, setStatus] = useState<ApiRuntimeStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<ApiRuntimeTask[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState('');
  const [workspaceId, setWorkspaceId] = useState('radarmatrix');
  const [description, setDescription] = useState('');
  const [contextRef, setContextRef] = useState('');
  const [scope, setScope] = useState('read_only');
  const [busy, setBusy] = useState(false);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [artifact, setArtifact] = useState<{ name: string; content: string } | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const selected = useMemo(() => tasks.find((t) => t.task_id === selectedId) || null, [tasks, selectedId]);

  async function refresh() {
    const [runtime, list] = await Promise.all([api.runtimeStatus(), api.runtimeTasks()]);
    if (runtime.ok && runtime.data) { setStatus(runtime.data); setStatusError(null); }
    else setStatusError(runtime.error?.message || 'Runtime status unavailable');
    if (list.ok && list.data) {
      setTasks(list.data.tasks);
      setListError(null);
      setSelectedId((current) => current || list.data!.tasks[0]?.task_id || null);
    } else {
      setListError(list.error?.message || 'Task list unavailable');
    }
  }

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => { void refresh(); }, 4000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!agentId && agents.length > 0) setAgentId(agents[0].id);
  }, [agents, agentId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormMessage(null);
    const result = await api.submitRuntimeTask({
      workspace_id: workspaceId,
      agent_id: agentId,
      task_description: description,
      context_reference: contextRef || undefined,
      permission_scope: scope,
      idempotency_key: `console-${workspaceId}-${agentId}-${description.slice(0, 80)}-${contextRef.slice(0, 40)}`,
    });
    setBusy(false);
    if (!result.ok || !result.data) {
      setFormMessage(result.error?.message || 'Task submission failed');
      return;
    }
    const task = result.data.task;
    setFormMessage(result.data.duplicate ? `Duplicate submission: showing existing task ${task.task_id}.` : `Task ${task.task_id} submitted to ${task.execution_provider}.`);
    setSelectedId(task.task_id);
    await refresh();
  }

  async function act(taskId: string, action: 'approve' | 'reject' | 'cancel' | 'retry' | 'run') {
    setActionBusy(`${taskId}:${action}`);
    const result = await api.runtimeTaskAction(taskId, action);
    setActionBusy(null);
    if (!result.ok) setFormMessage(result.error?.message || `Action ${action} failed`);
    await refresh();
  }

  async function openArtifact(taskId: string, name: string) {
    setArtifact(null);
    setArtifactError(null);
    const result = await api.runtimeArtifact(taskId, name);
    if (result.ok && result.data) setArtifact({ name: result.data.name, content: result.data.content });
    else setArtifactError(result.error?.message || 'Artifact could not be loaded');
  }

  const configured = status?.adapter.configured === true;
  const counts = status?.queue.byStatus || {};
  const timeline = selected ? timelineFor(selected) : [];

  return <>
    <div className="page-header">
      <div>
        <div className="eyebrow">TASK CENTRE <span>·</span> <b>NEURAL BRIDGE</b></div>
        <h1>Work, with <em>receipts.</em></h1>
        <p>Matrix owns the task. The Freebuff adapter executes it. Events, artifacts and the verification receipt return here.</p>
      </div>
      <Badge tone={configured ? 'green' : 'red'}>{configured ? 'FREEBUFF CONFIGURED' : 'FREEBUFF NOT CONFIGURED'}</Badge>
    </div>

    <div className="notice">
      <span><IconInfo size={13} /></span>
      <div>
        <strong>Execution provider: {status?.adapter.provider || 'freebuff'} · adapter v{status?.adapter.adapterVersion || '—'}</strong>
        <p>
          {configured
            ? `Interface: ${status?.adapter.interface || '@codebuff/sdk'} · agent ${status?.adapter.agent || '—'} · SDK ${status?.adapter.sdkVersion || 'installed'}. Live execution is enabled.`
            : `${status?.adapter.reason || statusError || 'Checking provider configuration…'} Execution is refused until CODEBUFF_API_KEY is set on the Matrix API service. No task is simulated.`}
        </p>
      </div>
    </div>

    <section className="task-summary">
      <div className="metric"><span>QUEUED</span><strong>{String(counts.QUEUED || 0).padStart(2, '0')}</strong><small>waiting</small><i /></div>
      <div className="metric"><span>RUNNING</span><strong>{String(counts.RUNNING || 0).padStart(2, '0')}</strong><small>in Freebuff</small><i className="blue" /></div>
      <div className="metric"><span>COMPLETED</span><strong>{String(counts.COMPLETED || 0).padStart(2, '0')}</strong><small>with receipt</small><i className="green" /></div>
      <div className="metric"><span>ATTENTION</span><strong>{String((counts.FAILED || 0) + (counts.DEAD_LETTER || 0) + (counts.CANCELLED || 0)).padStart(2, '0')}</strong><small>failed · cancelled</small><i className="red" /></div>
    </section>

    {formMessage && <div className="rt-message" role="status">{formMessage}</div>}
    {listError && <div className="rt-message" role="alert">{listError}</div>}

    <section className="panel rt-submit">
      <div className="panel-heading"><h2>Submit a task</h2><span>MATRIX → FREEBUFF</span></div>
      <form className="rt-form" onSubmit={submit}>
        <label className="rt-field">
          <span>Agent</span>
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)} required>
            {agents.length === 0 && <option value="">No registered agents</option>}
            {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} ({agent.id})</option>)}
          </select>
        </label>
        <label className="rt-field">
          <span>Workspace</span>
          <input value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} maxLength={120} required />
        </label>
        <label className="rt-field">
          <span>Permission scope</span>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="read_only">read_only — inspect only</option>
            <option value="test_branch_write">test_branch_write — needs founder approval</option>
          </select>
        </label>
        <label className="rt-field rt-wide">
          <span>Context reference (optional)</span>
          <input value={contextRef} onChange={(e) => setContextRef(e.target.value)} placeholder="Branch, path or note for the agent" maxLength={1000} />
        </label>
        <label className="rt-field rt-wide">
          <span>Task description</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} required placeholder="Describe the work for the selected agent…" />
        </label>
        <button type="submit" className="rt-primary" disabled={busy || !agentId || !description.trim()}>{busy ? 'Submitting…' : <>Send to Freebuff <IconArrow size={13} /></>}</button>
      </form>
      <p className="rt-caption">Write operations and consequential words in the description require founder approval before dispatch. Secrets are never sent in prompts or shown here.</p>
    </section>

    <div className="rt-layout">
      <section className="panel rt-list">
        <div className="panel-heading"><h2>Tasks</h2><span>{(tasks.length)} RECORD(S)</span></div>
        {tasks.length === 0 && <p className="rt-caption">No runtime tasks yet. Submit one above.</p>}
        {tasks.map((task) => <button key={task.task_id} type="button" className={`rt-task${task.task_id === selectedId ? ' is-selected' : ''}`} onClick={() => { setSelectedId(task.task_id); setArtifact(null); setArtifactError(null); }}>
          <div>
            <small>{task.task_id}</small>
            <strong>{task.task_description.slice(0, 90)}</strong>
            <em>{task.agent_id} · {task.permission_scope}</em>
          </div>
          <Badge tone={STATUS_TONE[task.execution_status] || 'neutral'}>{task.execution_status}</Badge>
        </button>)}
      </section>

      <section className="panel rt-detail">
        {!selected && <p className="rt-caption">Select a task to see its event timeline, artifacts and verification receipt.</p>}
        {selected && <>
          <div className="panel-heading"><h2>Task detail</h2><span>{selected.task_id}</span></div>
          <dl className="rt-facts">
            <div><dt>Status</dt><dd><Badge tone={STATUS_TONE[selected.execution_status] || 'neutral'}>{selected.execution_status}</Badge></dd></div>
            <div><dt>Approval</dt><dd><Badge tone={selected.approval_state === 'pending' ? 'gold' : selected.approval_state === 'rejected' ? 'red' : 'green'}>{selected.approval_state}</Badge></dd></div>
            <div><dt>Provider</dt><dd>{selected.execution_provider}</dd></div>
            <div><dt>Agent</dt><dd>{selected.agent_id}</dd></div>
            <div><dt>Workspace</dt><dd>{selected.workspace_id}</dd></div>
            <div><dt>Events</dt><dd>{selected.event_sequence.length}</dd></div>
          </dl>

          <div className="rt-actions">
            {selected.approval_state === 'pending' && selected.execution_status === 'QUEUED' && <>
              <button type="button" className="rt-primary" disabled={actionBusy !== null} onClick={() => void act(selected.task_id, 'approve')}>Approve and run</button>
              <button type="button" className="rt-secondary" disabled={actionBusy !== null} onClick={() => void act(selected.task_id, 'reject')}>Reject</button>
            </>}
            {(selected.execution_status === 'QUEUED' || selected.execution_status === 'RUNNING' || selected.execution_status === 'APPROVAL_WAITING' || selected.execution_status === 'RETRYABLE') &&
              <button type="button" className="rt-secondary" disabled={actionBusy !== null} onClick={() => void act(selected.task_id, 'cancel')}>Cancel</button>}
            {(selected.execution_status === 'RETRYABLE' || selected.execution_status === 'SUSPENDED') &&
              <button type="button" className="rt-secondary" disabled={actionBusy !== null} onClick={() => void act(selected.task_id, 'retry')}>Retry</button>}
            <button type="button" className="rt-secondary" onClick={() => void refresh()}>Refresh</button>
          </div>

          {selected.failure && <div className="rt-failure" role="alert"><strong>Execution did not complete</strong><p>{selected.failure.message}</p></div>}

          <h3 className="rt-section-title">Progress timeline</h3>
          {timeline.length === 0 ? <p className="rt-caption">No events recorded.</p> : <ol className="rt-timeline">
            {timeline.map((entry, index) => <li key={`${entry.at}-${entry.label}-${index}`} className={`rt-event ${entry.tone}`}>
              <span className="rt-dot" />
              <div>
                <strong>{entry.label}</strong>
                {entry.detail && <small>{entry.detail}</small>}
              </div>
              <time>{new Date(entry.at).toLocaleTimeString()}</time>
            </li>)}
          </ol>}

          <h3 className="rt-section-title">Verification result</h3>
          {selected.verification_result ? <div className={`rt-verification${selected.verification_result.passed ? ' is-passed' : ' is-failed'}`}>
            <div className="rt-verification-head">
              <Badge tone={selected.verification_result.passed ? 'green' : 'red'}>{selected.verification_result.passed ? 'VERIFIED PASS' : 'VERIFICATION FAILED'}</Badge>
              <small>{selected.verification_result.verifiedBy || 'neural-bridge'} · {selected.verification_result.verifiedAt ? new Date(selected.verification_result.verifiedAt).toLocaleString() : ''}</small>
            </div>
            <ul>
              {selected.verification_result.checks.map((check) => <li key={check.check}><span>{check.passed ? '✓' : '✗'}</span><code>{check.check}</code>{check.detail ? <em>{check.detail}</em> : null}</li>)}
            </ul>
            {selected.verification_result.receipt && <div className="rt-receipt">
              <small>receipt {selected.verification_result.receipt.receipt_id || '—'} · adapter {selected.verification_result.receipt.adapter || 'freebuff'} v{selected.verification_result.receipt.adapterVersion || '—'} · agent {selected.verification_result.receipt.agent_executed || '—'}</small>
              <small>provider events {selected.verification_result.receipt.provider_event_count ?? 0} · latency {selected.verification_result.receipt.latency_ms ?? 0} ms · output {selected.verification_result.receipt.output_type || '—'}</small>
            </div>}
          </div> : <p className="rt-caption">No verification recorded yet.</p>}

          <h3 className="rt-section-title">Artifacts</h3>
          {selected.artifact_references.length === 0 ? <p className="rt-caption">No artifacts stored for this task.</p> : <div className="rt-artifacts">
            {selected.artifact_references.map((ref) => <button key={ref.artifact_id} type="button" className="rt-artifact" onClick={() => void openArtifact(selected.task_id, ref.name)}>
              <strong>{ref.name}</strong><small>{ref.kind} · {ref.bytes ?? 0} B</small>
            </button>)}
          </div>}
          {artifactError && <p className="rt-caption" role="alert">{artifactError}</p>}
          {artifact && <div className="rt-artifact-viewer">
            <div><strong>{artifact.name}</strong><button type="button" className="rt-secondary" onClick={() => setArtifact(null)}>Close</button></div>
            <pre>{artifact.content.slice(0, 20000)}</pre>
          </div>}

          <h3 className="rt-section-title">Execution logs</h3>
          <div className="rt-logs">
            {(selected.lifecycle_log || []).length === 0 && <p className="rt-caption">No lifecycle log entries.</p>}
            {(selected.lifecycle_log || []).map((log, index) => <div key={`${log.at}-${log.event}-${index}`}>
              <time>{new Date(log.at).toLocaleTimeString()}</time> <code>{log.event}</code>{log.reason ? <span> — {String(log.reason)}</span> : null}
            </div>)}
          </div>
        </>}
      </section>
    </div>
    <p className="rt-caption"><IconSpark size={12} /> Matrix owns task identity, approvals and receipts. Freebuff executes. A task is never marked complete without a provider receipt.</p>
  </>;
}
