import type { SessionUser } from '../sync/remoteApi';

const KEY = 'dks.session';
export interface Session {
  token: string;
  user: SessionUser;
}

/** The token lives in localStorage so the app still opens offline. It carries no AI keys: those exist only on the server. */
export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}
export function saveSession(s: Session | null): void {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable (private mode): the session just will not survive a reload */
  }
}
