import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { todayKey } from '@dks/shared';
import { LocalDb, type LocalConflict } from '../data/localDb';
import { LocalStore } from '../data/store';
import { RemoteApi, type SessionUser } from '../sync/remoteApi';
import { SyncEngine } from '../sync/syncEngine';
import type { SyncStatus } from '../sync/syncStatus';
import { API_BASE } from '../config';
import { loadSession, saveSession, type Session } from './session';

export interface Services {
  db: LocalDb;
  store: LocalStore;
  api: RemoteApi;
  engine: SyncEngine;
}

interface AppContextValue extends Services {
  session: Session | null;
  sessionExpired: boolean;
  signedIn(s: Session): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<AppContextValue | null>(null);

function createServices(getToken: () => string | null, onExpired: () => void): Services {
  const db = new LocalDb();
  const store = new LocalStore(db);
  // eslint-disable-next-line prefer-const
  let engine!: SyncEngine;
  const api = new RemoteApi({ baseUrl: API_BASE, getToken, deviceId: () => store.deviceId(), isForcedOffline: () => engine.isForcedOffline() });
  engine = new SyncEngine(store, api);
  engine.onUnauthorized = onExpired;
  return { db, store, api, engine };
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [expired, setExpired] = useState(false);
  const services = useMemo(() => createServices(() => loadSession()?.token ?? null, () => setExpired(true)), []);

  // Resume on page load: the workspace id is known from the stored session, so everything works without the network.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    void (async () => {
      await services.store.setWorkspace(session.user.workspaceId);
      await services.store.ensureNote(todayKey(), { announce: true });
      if (!cancelled) await services.engine.start();
    })();
    return () => {
      cancelled = true;
    };
  }, [session, services]);

  const signedIn = useCallback(async (s: Session) => {
    const prev = await services.store.workspaceId();
    if (prev && prev !== s.user.workspaceId) await services.db.wipe(); // different account on this browser: never mix data
    saveSession(s);
    await services.store.setWorkspace(s.user.workspaceId);
    setExpired(false);
    setSession(s);
  }, [services]);

  const signOut = useCallback(async () => {
    services.engine.stop();
    await services.db.wipe();
    saveSession(null);
    setSession(null);
  }, [services]);

  const value = useMemo<AppContextValue>(() => ({ ...services, session, sessionExpired: expired, signedIn, signOut }), [services, session, expired, signedIn, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

export function useSyncStatus(): SyncStatus {
  const { engine } = useApp();
  return useSyncExternalStore(engine.subscribe, engine.getStatus);
}

export function useConflicts(): LocalConflict[] {
  const { store } = useApp();
  return useLiveQuery(() => store.activeConflicts(), [store], []) ?? [];
}

/** Re-render every `ms` (for countdowns such as "will retry in 12s"). */
export function useNow(ms: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, enabled]);
  return now;
}

export type { SessionUser };
