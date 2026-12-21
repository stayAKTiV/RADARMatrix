/**
 * Matrix IDE — Extensions and Integrations panels.
 *
 * Both panels read the same server-side registries used by Matrix Console.
 * Extension actions advance the governed registry lifecycle only; the registry
 * deliberately does not download or execute extension code. Integrations are
 * displayed from the shared gateway catalogue and retain its authorization state.
 */

import { useCallback, useEffect, useState } from 'react';
import { Codicon } from './Codicon';
import { remoteWorkspace, type RemoteExtension, type RemoteIntegration } from './remoteWorkspace';
import './ide-panels.css';

const LIFECYCLE_LABEL: Record<string, string> = {
  DISCOVERED: 'Discovered',
  REVIEWED: 'Reviewed',
  INSTALLED: 'Installed',
  CONFIGURED: 'Configured',
  ENABLED: 'Enabled',
  DISABLED: 'Disabled',
  REMOVED: 'Removed',
};

const INTEGRATION_STATE_LABEL: Record<string, string> = {
  DISCOVERED: 'Discovered',
  ADAPTER_IMPLEMENTED: 'Adapter implemented',
  AUTHENTICATION_REQUIRED: 'Authentication required',
  AUTHENTICATED: 'Authenticated',
  AUTHORIZATION_REQUIRED: 'Authorization required',
  AUTHORIZED: 'Authorized',
  CONNECTION_TESTED: 'Connection tested',
  AVAILABLE: 'Available',
  PENDING_AUTHORIZATION: 'Pending authorization',
  DISABLED: 'Disabled',
  DEGRADED: 'Degraded',
  UNAVAILABLE: 'Unavailable',
  REVOKED: 'Revoked',
  AUTHORIZED_VERIFIED: 'Authorized',
};

function stateTone(state: string): string {
  if (state === 'ENABLED' || state === 'AVAILABLE' || state === 'AUTHORIZED' || state === 'AUTHORIZED_VERIFIED') return 'ok';
  if (state === 'DISABLED' || state === 'REVOKED' || state === 'UNAVAILABLE') return 'off';
  if (state === 'DEGRADED' || state === 'PENDING_AUTHORIZATION' || state === 'AUTHENTICATION_REQUIRED' || state === 'AUTHORIZATION_REQUIRED') return 'warn';
  return 'idle';
}
export function ExtensionsPanel() {
  const [extensions, setExtensions] = useState<RemoteExtension[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await remoteWorkspace.extensions();
      setExtensions(data.extensions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Extensions unavailable');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const runLifecycle = async (ext: RemoteExtension, action: 'review' | 'install' | 'configure' | 'enable' | 'disable' | 'remove') => {
    const warning = action === 'enable'
      ? 'This changes the governed extension registry state only. It does not download or execute extension code. Continue?'
      : action === 'remove'
        ? 'Remove this extension from the Matrix registry?'
        : `Proceed with extension action: ${action}?`;
    if (!window.confirm(warning)) return;
    setBusyId(ext.id);
    setError(null);
    try {
      await remoteWorkspace.extensionAction(ext.id, action, {
        ...(action === 'review' ? { note: 'Founder reviewed in Matrix IDE' } : {}),
        ...(action === 'configure' ? { configuration: {} } : {}),
        ...(action === 'enable' ? { approved: true } : {}),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Extension action failed');
    } finally {
      setBusyId(null);
    }
  };

  const filtered = extensions.filter((ext) =>
    !query || ext.name.toLowerCase().includes(query.toLowerCase()) || ext.id.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="ide-panel" data-panel="extensions">
      <div className="ide-panel-head">
        <span className="ide-panel-title"><Codicon name="extensions" /> EXTENSIONS</span>
        <button type="button" className="ide-panel-refresh" onClick={() => void load()} aria-label="Refresh extensions"><Codicon name="refresh" /></button>
      </div>
      <div className="ide-host-boundary"><Codicon name="shield" /> Extension runtime unavailable · registry metadata only · no isolated host connected</div>
      <input
        className="ide-panel-search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search extensions…"
        aria-label="Search extensions"
      />
      {loading && <div className="ide-panel-note">Loading extension registry…</div>}
      {error && <div className="ide-panel-note ide-panel-error">{error}</div>}
      {!loading && !error && filtered.length === 0 && <div className="ide-panel-note">No extensions match.</div>}
      <div className="ide-panel-list">
        {filtered.map((ext) => (
          <div key={ext.id} className="ide-ext-card">
            <div className="ide-ext-top">
              <span className="ide-ext-name">{ext.name}</span>
              <span className={`ide-state-pill ${stateTone(ext.lifecycle)}`}>{LIFECYCLE_LABEL[ext.lifecycle] || ext.lifecycle}</span>
            </div>
            <div className="ide-ext-meta">
              <span>{ext.id}</span>
              <span>{ext.trustLevel.replace(/_/g, ' ')}</span>
            </div>
            {ext.requestedPermissions?.length > 0 && (
              <div className="ide-ext-perms">
                {ext.requestedPermissions.map((permission) => (
                  <span key={permission} className="ide-perm-chip">{permission}</span>
                ))}
              </div>
            )}
            {ext.note && <p className="ide-ext-note">{ext.note}</p>}
            <div className="ide-ext-foot">
              <span className="ide-ext-boundary"><Codicon name="shield" /> Governed registry · code is not executed</span>
            </div>
            {ext.lifecycle !== 'REMOVED' && (
              <div className="ide-ext-actions">
                {ext.lifecycle === 'DISCOVERED' && <button type="button" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'review')}>Review</button>}
                {ext.lifecycle === 'REVIEWED' && <button type="button" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'install')}>Record install</button>}
                {ext.lifecycle === 'INSTALLED' && <button type="button" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'configure')}>Configure</button>}
                {(ext.lifecycle === 'CONFIGURED' || ext.lifecycle === 'DISABLED') && <button type="button" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'enable')}>Enable state</button>}
                {ext.lifecycle === 'ENABLED' && <button type="button" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'disable')}>Disable</button>}
                {ext.lifecycle !== 'ENABLED' && ext.lifecycle !== 'DISCOVERED' && <button type="button" className="quiet" disabled={busyId === ext.id} onClick={() => void runLifecycle(ext, 'remove')}>Remove</button>}
                {busyId === ext.id && <span className="ide-panel-note">Saving…</span>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function IntegrationsPanel() {
  const [integrations, setIntegrations] = useState<RemoteIntegration[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await remoteWorkspace.integrations();
      setIntegrations(data.integrations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Integrations unavailable');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const runAction = async (item: RemoteIntegration, action: string) => {
    if (!item.executionReady || !item.assignments?.length) return;
    let assignment = item.assignments[0];
    if (item.assignments.length > 1) {
      const choices = item.assignments.map((entry, index) => `${index + 1}. ${entry.type}: ${entry.targetId} [${(entry.scopes || []).join(', ')}]`).join('\n');
      const selected = window.prompt(`Choose assignment number:\n${choices}`, '1');
      if (selected === null) return;
      const index = Number(selected) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= item.assignments.length) {
        setActionResult(`${item.id}:Invalid assignment selection.`);
        return;
      }
      const selectedAssignment = item.assignments[index];
      if (!selectedAssignment) return;
      assignment = selectedAssignment;
    }
    const raw = window.prompt(`JSON input for ${action} (use {} when no input is required):`, '{}');
    if (raw === null) return;
    let input: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Input must be a JSON object.');
      input = parsed as Record<string, unknown>;
    } catch (err) {
      setActionResult(`${item.id}:${err instanceof Error ? err.message : 'Invalid JSON input.'}`);
      return;
    }
    const writeAction = item.writeActions?.includes(action) === true;
    const consentAction = item.consentActions?.includes(action) === true;
    if (writeAction || consentAction) {
      const gate = writeAction && !item.approvalReady
        ? 'The server approval verifier is not configured.'
        : consentAction && !item.consentReady
          ? 'The server consent verifier is not configured.'
          : 'The IDE approval-token issuance flow is not implemented yet.';
      setActionResult(`${item.id}:${gate}`);
      return;
    }

    const key = `${item.id}:${action}`;
    setBusyAction(key);
    setActionResult(null);
    try {
      const result = await remoteWorkspace.integrationAction(item.id, action, input, assignment);
      setActionResult(`${item.id}:Completed ${action} · request ${result.requestId}`);
    } catch (err) {
      setActionResult(`${item.id}:${err instanceof Error ? err.message : `Action failed: ${action}`}`);
    } finally {
      setBusyAction(null);
      await load();
    }
  };

  const filtered = integrations.filter((item) =>
    !query || item.provider.toLowerCase().includes(query.toLowerCase()) ||
    item.id.toLowerCase().includes(query.toLowerCase()) ||
    (item.supportedActions || []).some((action) => action.toLowerCase().includes(query.toLowerCase())),
  );
  const operational = integrations.filter((item) =>
    item.executionReady && (item.executableActions || []).length > 0 && item.adapterImplemented &&
    item.authorizationState === 'AUTHORIZED_VERIFIED' &&
    item.connectionState === 'AVAILABLE' && item.lifecycleState === 'AVAILABLE',
  ).length;
  const available = integrations.filter((item) => item.lifecycleState === 'AVAILABLE').length;

  return (
    <div className="ide-panel" data-panel="integrations">
      <div className="ide-panel-head">
        <span className="ide-panel-title"><Codicon name="plug" /> INTEGRATIONS</span>
        <button type="button" className="ide-panel-refresh" onClick={() => void load()} aria-label="Refresh integrations"><Codicon name="refresh" /></button>
      </div>
      <div className="ide-int-summary">
        <span><strong>{integrations.length}</strong> registered</span>
        <span><strong>{available}</strong> available state</span>
        <span><strong>{operational}</strong> executable</span>
      </div>
      <div className="ide-host-boundary"><Codicon name="shield" /> Shared catalogue connected · no provider action adapters registered</div>
      <input
        className="ide-panel-search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search providers or actions…"
        aria-label="Search integrations and supported actions"
      />
      {loading && <div className="ide-panel-note">Loading shared integration catalogue…</div>}
      {error && <div className="ide-panel-note ide-panel-error">{error}</div>}
      {!loading && !error && filtered.length === 0 && <div className="ide-panel-note">No integrations match.</div>}
      <div className="ide-panel-list">
        {filtered.map((item) => {
          const executable = item.executionReady && (item.executableActions || []).length > 0 && item.adapterImplemented &&
            item.authorizationState === 'AUTHORIZED_VERIFIED' &&
            item.connectionState === 'AVAILABLE' && item.lifecycleState === 'AVAILABLE';
          return (
            <div key={item.id} className="ide-int-card">
              <div className="ide-int-top">
                <span className="ide-int-name">{item.provider}</span>
                <span className={`ide-state-pill ${executable ? 'ok' : stateTone(item.lifecycleState)}`}>
                  {executable ? 'Executable' : 'Catalogue only'}
                </span>
              </div>
              <div className="ide-int-meta">
                <span>{item.category}</span>
                <span>{INTEGRATION_STATE_LABEL[item.lifecycleState] || item.lifecycleState}</span>
              </div>
              <div className="ide-int-facts">
                <span>Adapter: {item.adapter || (item.adapterImplemented ? 'present' : 'not implemented')}</span>
                <span>Authorization: {item.authorizationState || 'unknown'}</span>
                <span>Connection: {item.connectionState || 'unknown'}</span>
                <span>Scope: {item.permissionScope || 'unspecified'}</span>
                <span>Assignments: {item.assignments?.length ?? 0}</span>
              </div>
              {(item.supportedActions || []).length > 0 && (
                <div className="ide-int-actions" aria-label={`Supported actions for ${item.provider}`}>
                  {(item.supportedActions || []).map((action) => (
                    <span key={action} className="ide-int-action">
                      {action}
                      {executable && (item.assignments?.length ?? 0) > 0 && item.executableActions?.includes(action) && !item.writeActions?.includes(action) && !item.consentActions?.includes(action) && (
                        <button
                          type="button"
                          className="ide-int-run"
                          disabled={busyAction === `${item.id}:${action}`}
                          onClick={() => void runAction(item, action)}
                        >
                          {busyAction === `${item.id}:${action}` ? 'Running…' : 'Run'}
                        </button>
                      )}
                      {(item.writeActions?.includes(action) || item.consentActions?.includes(action)) && (
                        <span className="ide-int-gated">{item.writeActions?.includes(action) ? 'approval-gated' : 'consent-gated'}</span>
                      )}
                      {!item.executableActions?.includes(action) && <span className="ide-int-gated">not wired</span>}
                    </span>
                  ))}
                </div>
              )}
              {executable && !item.assignments?.length && <div className="ide-int-foot">Assign this integration to a project, department or agent before running actions.</div>}
              {actionResult?.startsWith(`${item.id}:`) && <div className="ide-int-result" role="status">{actionResult.slice(item.id.length + 1)}</div>}
              <div className="ide-int-foot">
                <Codicon name="shield" />
                {executable
                  ? 'Execution is gated by server-side adapter and scope checks.'
                  : item.executionReason === 'NO_ADAPTER_REGISTERED'
                    ? 'Action names are catalogue metadata; no trusted server adapter is registered.'
                    : 'Execution requires a verified adapter, authorization and live connection.'}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
