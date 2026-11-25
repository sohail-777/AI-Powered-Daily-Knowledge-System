/** Sync badge states from the design system: synced, pending (count), syncing, offline, error. */
export type SyncState = 'synced' | 'pending' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  /** Browser/network reachability as far as we know. false = banner "You're offline…". */
  online: boolean;
  state: SyncState;
  pending: number;
  lastSyncAt: number | null;
  /** Human-readable reason for the error state. */
  error: string | null;
  /** When the next automatic retry fires (ms epoch), for "will retry in 30s". */
  nextRetryAt: number | null;
  /** The demo toggle is on. */
  simulatedOffline: boolean;
}

export const initialStatus: SyncStatus = { online: true, state: 'synced', pending: 0, lastSyncAt: null, error: null, nextRetryAt: null, simulatedOffline: false };

export function deriveState(s: Pick<SyncStatus, 'online' | 'pending' | 'error'> & { syncing: boolean }): SyncState {
  if (!s.online) return 'offline';
  if (s.syncing) return 'syncing';
  if (s.error) return 'error';
  return s.pending > 0 ? 'pending' : 'synced';
}

export function statusLabel(s: SyncStatus, now = Date.now()): string {
  const n = s.pending;
  const changes = `${n} change${n === 1 ? '' : 's'}`;
  switch (s.state) {
    case 'synced': return '✓ Synced · up to date';
    case 'pending': return `● Pending · ${changes} waiting`;
    case 'syncing': return `⟳ Syncing · sending ${changes}…`;
    case 'offline': return n > 0 ? `○ Offline · ${changes} saved on this device` : '○ Offline · saved on this device';
    case 'error': {
      const secs = s.nextRetryAt ? Math.max(1, Math.round((s.nextRetryAt - now) / 1000)) : null;
      return `✕ Sync error · ${secs ? `will retry in ${secs}s` : 'will retry'}`;
    }
  }
}
