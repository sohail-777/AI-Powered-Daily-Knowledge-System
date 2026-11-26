import { useState } from 'react';
import { statusLabel } from '../../sync/syncStatus';
import { useApp, useConflicts, useNow, useSyncStatus } from '../../state/app';
import { ConflictsPanel } from './ConflictsPanel';

/** Always-visible sync state: text + icon (never colour alone), announced politely to screen readers. */
export function SyncBar() {
  const { engine } = useApp();
  const s = useSyncStatus();
  const conflicts = useConflicts();
  const [open, setOpen] = useState(false);
  const now = useNow(1000, s.state === 'error');
  const busy = s.state === 'syncing';

  return (
    <footer className={`syncbar state-${s.state}`}>
      <div className="sync-main" role="status" aria-live="polite" aria-atomic="true" data-testid="sync-status">
        <span className="sync-label">{statusLabel(s, now)}</span>
        {s.state === 'error' && s.error && <span className="sync-detail"> — {s.error}</span>}
        {s.lastSyncAt && s.state === 'synced' && <span className="sync-detail small"> · last synced {new Date(s.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
      </div>
      <div className="sync-actions">
        {conflicts.length > 0 && (
          <button type="button" className="btn warn" onClick={() => setOpen(true)} data-testid="open-conflicts">
            ⚠ {conflicts.length} conflict{conflicts.length === 1 ? '' : 's'} to review
          </button>
        )}
        <button type="button" className="btn" onClick={() => void engine.syncNow()} disabled={busy || !s.online}>Sync now</button>
        <label className="toggle" title="Pretend the network is gone, to try the offline behaviour">
          <input type="checkbox" checked={s.simulatedOffline} onChange={(e) => engine.setSimulatedOffline(e.target.checked)} />
          <span>Simulate offline</span>
        </label>
      </div>
      {open && <ConflictsPanel onClose={() => setOpen(false)} />}
    </footer>
  );
}

export function OfflineBanner() {
  const s = useSyncStatus();
  if (s.online) return null;
  return (
    <div className="banner offline" role="status">
      <strong>You’re offline.</strong> Changes are saved on this device and will sync when you’re back online.
    </div>
  );
}
