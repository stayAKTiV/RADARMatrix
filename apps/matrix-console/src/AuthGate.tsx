import { useEffect, useState } from 'react';
import { App } from './App';
import { api } from './api';
import { CommandPromptMark } from './CommandPromptMark';
import './auth-gate.css';

// Cloudflare Access login URLs are scoped to the application's AUD tag,
// not its hostname.
const ACCESS_AUD = '15a022568fabe54f423f5d59052d842932aedfa7e11610811e39737dd2fc23d3';

export function AuthGate() {
  const [status, setStatus] = useState<{ configured: boolean; authenticated: boolean } | null>(null);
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

  function signIn() {
    window.location.assign(`/cdn-cgi/access/login/${ACCESS_AUD}`);
  }

  function signOut() {
    window.location.assign('/cdn-cgi/access/logout');
  }

  if (loading) return <main className="auth-gate"><div className="auth-card"><CommandPromptMark size={42}/><p>Verifying Google Access session…</p></div></main>;

  if (status?.authenticated) return <><App/><button className="matrix-lock-button" onClick={signOut} aria-label="Sign out of RADARMatrix">LOCK</button></>;

  return <main className="auth-gate">
    <section className="auth-card">
      <div className="auth-mark"><CommandPromptMark size={42}/><span>RADAR<span>MATRIX</span></span></div>
      <p className="auth-kicker">NEURAL OPERATING ENVIRONMENT</p>
      <h1>{status?.configured ? 'Google sign-in required' : 'Secure access is unavailable'}</h1>
      <p className="auth-copy">{status?.configured
        ? 'Continue with the authorized Google account to enter the private RADARMatrix environment.'
        : 'The API is not configured to verify Cloudflare Access. Contact the RADARMatrix administrator.'}</p>
      {status?.configured && <button type="button" onClick={signIn}>CONTINUE WITH GOOGLE</button>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="auth-refresh" onClick={() => void refresh()}>RECHECK ACCESS</button>
    </section>
  </main>;
}
