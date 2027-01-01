import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { App } from './App';
import { api } from './api';
import { CommandPromptMark } from './CommandPromptMark';
import './auth-gate.css';

export function AuthGate() {
  const [status, setStatus] = useState<{ configured: boolean; authenticated: boolean } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingLock, setConfirmingLock] = useState(false);

  async function refresh() {
    setLoading(true);
    const result = await api.authStatus();
    if (result.ok && result.data) {
      setStatus(result.data);
      setError('');
    } else {
      setStatus(null);
      setError(result.error?.message || 'The RADARMatrix API could not be reached.');
    }
    setLoading(false);
  }

  useEffect(() => { void refresh(); }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !passcode) return;
    setSubmitting(true);
    setError('');
    const result = await api.login(passcode);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error?.message || 'Admin login failed.');
      return;
    }
    setPasscode('');
    await refresh();
  }

  async function signOut() {
    setConfirmingLock(false);
    await api.logout();
    await refresh();
  }

  useEffect(() => {
    if (!confirmingLock) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setConfirmingLock(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmingLock]);

  if (loading) return <main className="auth-gate"><div className="auth-card"><CommandPromptMark size={42}/><p>Verifying RADARMatrix admin session…</p></div></main>;

  if (status?.authenticated) return <>
    <App/>
    {confirmingLock && <div className="matrix-lock-scrim" onClick={() => setConfirmingLock(false)} aria-hidden="true"/>}
    <div className="matrix-lock-dock">
      {confirmingLock && <div className="matrix-lock-confirm" role="dialog" aria-modal="false" aria-label="Confirm lock">
        <p>Lock the console?</p>
        <div className="matrix-lock-actions">
          <button type="button" className="matrix-lock-cancel" onClick={() => setConfirmingLock(false)}>CANCEL</button>
          <button type="button" className="matrix-lock-confirm-yes" onClick={() => void signOut()}>LOCK</button>
        </div>
      </div>}
      <button className="matrix-lock-button" onClick={() => setConfirmingLock(true)} aria-label="Lock RADARMatrix" aria-expanded={confirmingLock}>LOCK</button>
    </div>
  </>;

  return <main className="auth-gate">
    <section className="auth-card">
      <div className="auth-mark"><CommandPromptMark size={42}/><span>RADAR<span>MATRIX</span></span></div>
      <p className="auth-kicker">PRIVATE FOUNDER CONSOLE</p>
      <h1>{status?.configured === false ? 'Admin access is not configured' : 'Enter admin passcode'}</h1>
      <p className="auth-copy">{status?.configured === false
        ? 'The founder passcode and session signing secret must be configured on the RADARMatrix API service before login can be enabled.'
        : 'Enter the founder admin passcode to unlock the private RADARMatrix environment.'}</p>
      {status?.configured !== false && <form className="auth-form" onSubmit={signIn}>
        <label htmlFor="radarmatrix-passcode">ADMIN PASSCODE</label>
        <input id="radarmatrix-passcode" type="password" autoComplete="current-password" value={passcode} onChange={(event) => setPasscode(event.target.value)} placeholder="Enter passcode" required maxLength={256} />
        <button type="submit" disabled={submitting || !passcode}>{submitting ? 'VERIFYING…' : 'UNLOCK CONSOLE'}</button>
      </form>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="auth-refresh" onClick={() => void refresh()}>RECHECK SECURITY STATUS</button>
    </section>
  </main>;
}
