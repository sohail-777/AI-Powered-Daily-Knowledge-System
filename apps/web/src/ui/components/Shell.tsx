import { useState, type FormEvent } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { todayKey } from '@dks/shared';
import { useApp, useSyncStatus } from '../../state/app';
import { OfflineBanner, SyncBar } from './SyncBar';
import { ConfirmDialog } from './Dialogs';

export function Shell() {
  const { session, signOut, sessionExpired } = useApp();
  const status = useSyncStatus();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [confirmOut, setConfirmOut] = useState(false);

  const search = (e: FormEvent) => { e.preventDefault(); nav(`/search?q=${encodeURIComponent(q)}`); };
  const out = async () => { await signOut(); nav('/signin'); };

  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Daily Knowledge home">Daily Knowledge</Link>
        <nav aria-label="Main">
          <NavLink to={`/day/${todayKey()}`} className={({ isActive }) => (isActive ? 'active' : '')}>Today</NavLink>
          <NavLink to="/search" className={({ isActive }) => (isActive ? 'active' : '')}>Search</NavLink>
        </nav>
        <form className="quick-search" onSubmit={search} role="search">
          <label className="sr-only" htmlFor="quick-q">Search notes</label>
          <input id="quick-q" type="search" placeholder="Search notes…" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <div className="user">
          <span className="muted-on-dark small" title={session?.user.email}>{session?.user.displayName}</span>
          <button type="button" className="btn ghost-dark" onClick={() => (status.pending > 0 ? setConfirmOut(true) : void out())}>Sign out</button>
        </div>
      </header>
      <OfflineBanner />
      {sessionExpired && (
        <div className="banner warn" role="alert">
          Your session expired, so syncing is paused. <Link to="/signin?expired=1">Sign in again</Link>. Your notes on this device are safe.
        </div>
      )}
      <div id="main" className="main" tabIndex={-1}>
        <Outlet />
      </div>
      <SyncBar />
      {confirmOut && (
        <ConfirmDialog
          title="Sign out with unsynced changes?"
          body={`${status.pending} change${status.pending === 1 ? ' has' : 's have'} not synced yet. Signing out removes the notes stored on this device, so they would be lost.`}
          confirmLabel="Sign out anyway"
          onCancel={() => setConfirmOut(false)}
          onConfirm={() => void out()}
        />
      )}
    </div>
  );
}
