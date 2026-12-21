import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { App } from './App';
import { api } from './api';
import { CommandPromptMark } from './CommandPromptMark';
import './auth-gate.css';

export function AuthGate() {
  const [status, setStatus] = useState<{ configured: boolean; authenticated: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [enrollment, setEnrollment] = useState<{ secret: string; uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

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

  async function login(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    const result = await api.authLogin(code);
    setBusy(false);
    if (result.ok) {
      setStatus({ configured: true, authenticated: true });
      setCode('');
    } else setError(result.error?.message || 'Authentication failed.');
  }

  async function unlock() {
    if (!setupToken.trim() || busy) return;
    setBusy(true); setError('');
    const result = await api.authEnrollment(setupToken.trim());
    setBusy(false);
    if (result.ok && result.data) setEnrollment(result.data);
    else setError(result.error?.message || 'Enrollment details are unavailable.');
  }

  async function lock() {
    await api.authLogout();
    setEnrollment(null);
    setStatus({ configured: true, authenticated: false });
  }

  if (loading) return <main className="auth-gate"><div className="auth-card"><CommandPromptMark size={42}/><p>Checking secure Matrix session…</p></div></main>;

  if (status?.authenticated) return <><App/><button className="matrix-lock-button" onClick={() => void lock()} aria-label="Lock RADARMatrix">LOCK</button></>;

  return <main className="auth-gate">
    <section className="auth-card">
      <div className="auth-mark"><CommandPromptMark size={42}/><span>RADAR<span>MATRIX</span></span></div>
      <p className="auth-kicker">NEURAL OPERATING ENVIRONMENT</p>
      <h1>{status?.configured ? 'Authenticator required' : 'Secure access is not configured'}</h1>
      <p className="auth-copy">{status?.configured
        ? 'Open Google Authenticator and enter the current six-digit RADARMatrix code.'
        : 'The server is intentionally locked until its TOTP and session secrets are configured in Render. No unauthenticated API access is enabled.'}</p>
      {status?.configured && <form onSubmit={login} className="auth-form">
        <label htmlFor="matrix-totp">Six-digit code</label>
        <input id="matrix-totp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g,'').slice(0,6))} placeholder="000000" />
        <button type="submit" disabled={busy || code.length !== 6}>{busy ? 'VERIFYING…' : 'UNLOCK MATRIX'}</button>
      </form>}
      <details className="auth-enrol">
        <summary>Authenticator setup</summary>
        <p>After the server secrets have been configured, enter the one-time setup token to reveal the Google Authenticator setup key. In Google Authenticator choose <b>Add a code → Enter a setup key</b>.</p>
        <label htmlFor="matrix-setup-token">One-time setup token</label>
        <input id="matrix-setup-token" autoComplete="off" value={setupToken} onChange={(event) => setSetupToken(event.target.value)} placeholder="Setup token from Render environment" />
        <button type="button" onClick={() => void unlock()} disabled={busy || !setupToken.trim()}>SHOW SETUP KEY</button>
        {enrollment && <div className="auth-secret">
          <small>ACCOUNT NAME</small><strong>RADARMatrix Administrator</strong>
          <small>SECRET KEY — keep private</small><code>{enrollment.secret}</code>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(enrollment.secret)}>COPY SETUP KEY</button>
          <small>Provisioning URI</small><code className="auth-uri">{enrollment.uri}</code>
          <p>Remove RADARMATRIX_SETUP_TOKEN from Render after saving this account in Google Authenticator.</p>
        </div>}
      </details>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="auth-refresh" onClick={() => void refresh()}>RECHECK SERVER</button>
    </section>
  </main>;
}
