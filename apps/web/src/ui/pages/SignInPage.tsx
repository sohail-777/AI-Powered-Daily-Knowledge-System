import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../../state/app';
import { ApiError, NetworkError } from '../../sync/remoteApi';

export function SignInPage() {
  const { api, signedIn, sessionExpired } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name || email.split('@')[0]!);
      await signedIn({ token: res.token, user: res.user });
      nav('/', { replace: true });
    } catch (err) {
      if (err instanceof NetworkError) setError('You’re offline. Connect to the internet to sign in the first time. After that the app works offline.');
      else if (err instanceof ApiError) setError(err.status === 401 ? 'Email or password is incorrect.' : err.message);
      else setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <form className="signin-card" onSubmit={submit} aria-labelledby="signin-title">
        <h1 id="signin-title">Daily Knowledge</h1>
        <p className="muted">{mode === 'login' ? 'Sign in to your notes.' : 'Create an account.'} Your notes are written on this device first and synced in the background.</p>
        {(sessionExpired || params.get('expired')) && <p className="notice" role="status">Your session expired. Sign in again; notes saved on this device are kept.</p>}
        {mode === 'register' && (
          <label className="field"><span>Display name</span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
        )}
        <label className="field"><span>Email</span><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus /></label>
        <label className="field"><span>Password</span><input type="password" required minLength={mode === 'register' ? 8 : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        {error && <p className="error-box" role="alert">{error}</p>}
        <button className="btn primary block" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="btn ghost block" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
          {mode === 'login' ? 'New here? Create an account' : 'I already have an account'}
        </button>
        <details className="demo-hint">
          <summary>Demo account (synthetic data)</summary>
          <p>After running <code>npm run db:seed</code>: <strong>demo@example.test</strong> / <strong>demo-password-123</strong></p>
          <button type="button" className="btn" onClick={() => { setMode('login'); setEmail('demo@example.test'); setPassword('demo-password-123'); }}>Fill in demo credentials</button>
        </details>
      </form>
    </main>
  );
}
