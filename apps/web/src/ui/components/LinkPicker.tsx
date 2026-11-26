import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp } from '../../state/app';
import { searchLocal } from '../../search/localSearch';
import { Modal } from './Dialogs';
import type { LocalNode } from '../../data/localDb';

/** Pick another bullet to point a "link" bullet at. Searches the local copy, so it works offline. */
export function LinkPicker({ excludeId, onPick, onClose }: { excludeId: string; onPick(id: string): void; onClose(): void }) {
  const { store } = useApp();
  const all = useLiveQuery(() => store.liveNodes(), [store], [] as LocalNode[]);
  const [q, setQ] = useState('');
  const hits = useMemo(() => searchLocal(all ?? [], { q, limit: 15 }).filter((h) => h.nodeId !== excludeId), [all, q, excludeId]);
  return (
    <Modal title="Link to a bullet" onClose={onClose}>
      <label className="field">
        <span>Search your notes</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. shortcuts" />
      </label>
      {hits.length === 0 ? <p className="muted">No matching bullets.</p> : (
        <ul className="pick-list">
          {hits.map((h) => (
            <li key={h.nodeId}>
              <button type="button" className="pick-item" onClick={() => onPick(h.nodeId)}>
                <span className="muted">{h.noteDate}</span> {h.content.slice(0, 90) || '(empty)'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
