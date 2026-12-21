/**
 * Matrix IDE — Extensions and Integrations panels.
 *
 * Both panels read the SAME server-side registries the Matrix Console uses:
 * the extension registry (apps/mcp-server/src/runtime/extensions.cjs) and the
 * shared Integration Gateway catalogue. Nothing is executed in the browser;
 * extension lifecycle actions are shown as server-managed state only.
 */

import { useCallback, useEffect, useState } from 'react';
import { Boxes, Plug, RefreshCw, ShieldCheck } from 'lucide-react';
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

  const filtered = extensions.filter((ext) =>
    !query || ext.name.toLowerCase().includes(query.toLowerCase()) || ext.id.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="ide-panel" data-panel="extensions">
      <div className="ide-panel-head">
        <span className="ide-panel-title"><Boxes size={14} /> EXTENSIONS</span>
        <button type="button" className="ide-panel-refresh" onClick={() => void load()} aria-label="Refresh extensions"><RefreshCw size={13} /></button>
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
              <span className="ide-ext-boundary"><ShieldCheck size={12} /> Server-managed · no browser execution</span>
            </div>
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
        <span className="ide-panel-title"><Plug size={14} /> INTEGRATIONS</span>
        <button type="button" className="ide-panel-refresh" onClick={() => void load()} aria-label="Refresh integrations"><RefreshCw size={13} /></button>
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
