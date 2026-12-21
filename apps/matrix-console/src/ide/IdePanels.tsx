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
  DISCOVERED: 'Available',
  AUTHORIZED: 'Connected',
  AUTHORIZED_VERIFIED: 'Connected',
  PENDING_AUTHORIZATION: 'Pending authorization',
  DISABLED: 'Disabled',
  DEGRADED: 'Degraded',
  UNAVAILABLE: 'Unavailable',
  REVOKED: 'Revoked',
};

function stateTone(state: string): string {
  if (state === 'ENABLED' || state === 'AUTHORIZED' || state === 'AUTHORIZED_VERIFIED') return 'ok';
  if (state === 'DISABLED' || state === 'REVOKED' || state === 'UNAVAILABLE') return 'off';
  if (state === 'DEGRADED' || state === 'PENDING_AUTHORIZATION') return 'warn';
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

  const filtered = integrations.filter((item) =>
    !query || item.provider.toLowerCase().includes(query.toLowerCase()) || item.id.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="ide-panel" data-panel="integrations">
      <div className="ide-panel-head">
        <span className="ide-panel-title"><Codicon name="plug" /> INTEGRATIONS</span>
        <button type="button" className="ide-panel-refresh" onClick={() => void load()} aria-label="Refresh integrations"><Codicon name="refresh" /></button>
      </div>
      <input
        className="ide-panel-search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search integrations…"
        aria-label="Search integrations"
      />
      {loading && <div className="ide-panel-note">Loading shared integration catalogue…</div>}
      {error && <div className="ide-panel-note ide-panel-error">{error}</div>}
      {!loading && !error && filtered.length === 0 && <div className="ide-panel-note">No integrations match.</div>}
      <div className="ide-panel-list">
        {filtered.map((item) => (
          <div key={item.id} className="ide-int-card">
            <div className="ide-int-top">
              <span className="ide-int-name">{item.provider}</span>
              <span className={`ide-state-pill ${stateTone(item.lifecycleState)}`}>
                {INTEGRATION_STATE_LABEL[item.lifecycleState] || item.lifecycleState}
              </span>
            </div>
            <div className="ide-int-meta">
              <span>{item.category}</span>
              <span>{item.adapterImplemented ? 'adapter implemented' : 'adapter not implemented'}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
