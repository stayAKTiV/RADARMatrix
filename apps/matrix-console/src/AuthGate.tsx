import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

type AuthStatus = { configured: boolean; authenticated: boolean };

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    try {
      const response = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok || !payload?.success) throw new Error(payload?.error?.message || 'Authentication service unavailable');
      setStatus(payload.data as AuthStatus);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Authentication service unavailable');
      setStatus({ configured: false, authenticated: false });
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code) || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const payload = await response.json();
      if (!response.ok || !payload?.success) throw new Error(payload?.error?.message || 'The code was not accepted');
      setCode('');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The code was not accepted');
    } finally {
      setBusy(false);
    }
  }

  async function lock() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    setStatus({ configured: true, authenticated: false });
    setCode('');
  }

  if (!status) return <main className="matrix-auth"><div className="matrix-auth-card"><span className="matrix-auth-mark">RADAR<span>MATRIX</span></span><p>Checking secure session…</p></div></main>;

  if (status.authenticated) {
    return <>{children}<button className="matrix-auth-lock" type="button" onClick={() => void lock()} aria-label="Lock RADARMatrix">LOCK</button></>;
  }

  return (
    <main className="matrix-auth">
      <section className="matrix-auth-card" aria-labelledby="matrix-auth-title">
        <div className="matrix-auth-mark"><span className="matrix-auth-terminal">›_</span> RADAR<span>MATRIX</span></div>
        <p className="matrix-auth-kicker">PRIVATE OPERATING ENVIRONMENT</p>
        <h1 id="matrix-auth-title">Authentication required.</h1>
        {!status.configured ? (
          <div className="matrix-auth-message" role="alert">
            <strong>Authenticator is not configured on the API host.</strong>
            <p>Add <code>RADARMATRIX_TOTP_SECRET</code> and <code>RADARMATRIX_SESSION_SECRET</code> to the Render environment before enabling this service.</p>
          </div>
        ) : (
          <form onSubmit={submit}>
            <label htmlFor="matrix-totp-code">Google Authenticator code</label>
            <input
              id="matrix-totp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              minLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              aria-describedby="matrix-auth-help matrix-auth-error"
              required
            />
            <p id="matrix-auth-help">Enter the current six-digit code from your saved RADARMatrix entry in Google Authenticator.</p>
            {error && <p id="matrix-auth-error" className="matrix-auth-error" role="alert">{error}</p>}
            <button type="submit" disabled={busy || code.length !== 6}>{busy ? 'VERIFYING…' : 'UNLOCK MATRIX'}</button>
          </form>
        )}
        {error && !status.configured && <p className="matrix-auth-error" role="alert">{error}</p>}
        <small className="matrix-auth-foot">TOTP · 30-second codes · server-verified session</small>
      </section>
    </main>
  );
}
