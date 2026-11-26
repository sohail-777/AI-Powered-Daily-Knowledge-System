import { Link } from 'react-router-dom';
import { todayKey } from '@dks/shared';
import { useApp, useConflicts } from '../../state/app';
import type { LocalConflict } from '../../data/localDb';
import { Modal } from './Dialogs';

const EXPLAIN: Record<LocalConflict['kind'], string> = {
  edit_edit: 'This bullet was edited on two devices at the same time. The more recent edit was kept; your text is shown below so nothing is lost.',
  edit_deleted: 'This bullet was deleted on another device, so your edit could not be applied.',
  deleted_after_edit: 'A bullet you edited was deleted on another device. The delete wins; your latest text is shown below.',
  parent_deleted: 'A bullet you added was left out because its parent was deleted on another device.',
  cycle_prevented: 'A move was cancelled because, combined with a move on another device, it would have put a bullet inside itself.',
  rejected: 'The server could not accept this change. Your text is kept here so you can restore it.',
};

const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { content?: unknown }).content === 'string' ? (v as { content: string }).content : null);

export function ConflictsPanel({ onClose }: { onClose(): void }) {
  const { store, engine } = useApp();
  const conflicts = useConflicts();
  return (
    <Modal title="Sync conflicts" onClose={onClose} wide>
      <p className="muted">
        When two devices change the same thing, the app picks one result predictably (see <em>docs/sync-and-conflicts.md</em>) and keeps the other version here, so nothing disappears silently.
      </p>
      {conflicts.length === 0 && <p role="status">All clear. No conflicts to review.</p>}
      <ul className="conflicts">
        {conflicts.map((c) => {
          const mine = textOf(c.yourValue);
          const current = textOf(c.currentValue);
          return (
            <li key={c.id} className="conflict">
              <p><strong>{c.kind === 'rejected' ? 'Change not accepted' : 'Conflict'}</strong>{c.noteDate ? ` · ${c.noteDate}` : ''}</p>
              <p>{EXPLAIN[c.kind]}</p>
              {mine !== null && <blockquote><span className="label">Your version</span>{mine || '(empty)'}</blockquote>}
              {current !== null && <blockquote className="current"><span className="label">Kept</span>{current || '(empty)'}</blockquote>}
              {mine === null && c.field && <p className="muted small">Changed: {c.field}</p>}
              <div className="conflict-actions">
                {mine && (
                  <button type="button" className="btn primary" onClick={async () => { await store.restoreConflict(c, c.noteDate ?? todayKey()); engine.notifyLocalChange(); }}>
                    Restore my version as a new bullet
                  </button>
                )}
                {c.noteDate && c.kind !== 'rejected' && <Link className="btn" to={`/day/${c.noteDate}?node=${c.nodeId}`} onClick={onClose}>Go to bullet</Link>}
                <button type="button" className="btn" onClick={() => void store.dismissConflict(c.id)}>Dismiss</button>
              </div>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
