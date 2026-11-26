import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { NodeType } from '@dks/shared';
import { useApp } from '../../state/app';
import type { LocalNode } from '../../data/localDb';
import { planDrop, subtreeIds, visibleRows, type DropZone } from '../../domain/outline';
import { NodeRow } from './NodeRow';
import { ConfirmDialog } from './Dialogs';
import { LinkPicker } from './LinkPicker';

interface Props {
  date: string;
  highlightId: string | null;
  selectedId: string | null;
  onSelect(id: string | null): void;
}

/**
 * The daily outliner. Every command writes to IndexedDB (LocalStore) and then nudges the sync engine; the UI is a live
 * query over the local data, so what you see is always what is saved on this device.
 */
export function Outliner({ date, highlightId, selectedId, onSelect }: Props) {
  const { store, engine } = useApp();
  const nodes = useLiveQuery(() => store.dayNodes(date), [store, date]);
  const allLive = useLiveQuery(() => store.liveNodes(), [store], [] as LocalNode[]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const caretRef = useRef<number | 'start' | 'end'>('end');
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; zone: DropZone } | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; count: number } | null>(null);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  // While a structural command (Enter, Tab, move, delete) is being written, the editor is read-only: a keystroke that
  // arrives in that gap is dropped instead of landing in the wrong bullet.
  const [busy, setBusy] = useState(false);
  const guard = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  const rows = useMemo(() => (nodes ? visibleRows(nodes) : []), [nodes]);
  const byId = useMemo(() => new Map((allLive ?? []).map((n) => [n.id, n])), [allLive]);

  const changed = useCallback(() => engine.notifyLocalChange(), [engine]);
  const focusRow = useCallback((id: string, caret: number | 'start' | 'end' = 'end') => {
    caretRef.current = caret;
    setActiveId(id);
    onSelect(id);
    setFocusTick((t) => t + 1);
  }, [onSelect]);

  // leaving a day clears the editing state
  useEffect(() => { setActiveId(null); }, [date]);

  // scroll a highlighted (searched / linked) bullet into view
  useEffect(() => {
    if (!highlightId || !nodes) return;
    document.querySelector(`[data-node-id="${highlightId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightId, nodes]);

  /* ------------------------------------------------------------ commands */
  const addRoot = async () => {
    const n = await store.createNode({ noteDate: date });
    changed();
    focusRow(n.id, 'start');
  };

  const run = async (fn: () => Promise<unknown>) => {
    await fn();
    changed();
  };

  const requestDelete = async (id: string) => {
    const day = nodes ?? [];
    const count = subtreeIds(day, id).length;
    const n = day.find((x) => x.id === id);
    if (count > 1 || (n && n.content.trim().length > 40)) setConfirm({ id, count });
    else await doDelete(id);
  };
  const doDelete = async (id: string, focusPrev = true) => {
    const idx = rows.findIndex((r) => r.node.id === id);
    const prev = rows[idx - 1]?.node.id ?? rows[idx + 1]?.node.id ?? null;
    await run(() => store.deleteNode(id));
    setConfirm(null);
    if (prev && focusPrev) focusRow(prev, 'end');
    else setActiveId(null);
  };

  const onKeyDown = async (e: KeyboardEvent<HTMLTextAreaElement>, node: LocalNode) => {
    const el = e.currentTarget;
    const idx = rows.findIndex((r) => r.node.id === node.id);
    const mod = e.metaKey || e.ctrlKey;
    if (e.nativeEvent.isComposing) return;

    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      e.preventDefault();
      const row = rows[idx];
      await guard(async () => {
        if (node.content === '' && row && row.depth > 0 && !row.hasChildren) {
          await run(() => store.outdent(node.id)); // Enter on an empty nested bullet = "finish this list level"
          focusRow(node.id, 'start');
          return;
        }
        const created = await store.splitNode(node.id, el.selectionStart);
        changed();
        if (created) focusRow(created.id, 'start');
      });
      return;
    }
    if (e.key === 'Enter' && mod) {
      e.preventDefault();
      await run(() => (node.nodeType === 'task' ? store.updateNode(node.id, { done: !node.done }) : store.updateNode(node.id, { nodeType: 'task' })));
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const caret = el.selectionStart;
      await guard(async () => {
        await run(() => (e.shiftKey ? store.outdent(node.id) : store.indent(node.id)));
        focusRow(node.id, caret);
      });
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const caret = el.selectionStart;
      await guard(async () => {
        await run(() => store.move(node.id, e.key === 'ArrowUp' ? 'up' : 'down'));
        focusRow(node.id, caret);
      });
      return;
    }
    if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const hasKids = rows[idx]?.hasChildren;
      if (hasKids) await run(() => store.updateNode(node.id, { collapsed: e.key === 'ArrowUp' }));
      return;
    }
    if (e.key === 'ArrowUp' && !el.value.slice(0, el.selectionStart).includes('\n') && idx > 0) {
      e.preventDefault();
      focusRow(rows[idx - 1]!.node.id, 'end');
      return;
    }
    if (e.key === 'ArrowDown' && !el.value.slice(el.selectionEnd).includes('\n') && idx < rows.length - 1) {
      e.preventDefault();
      focusRow(rows[idx + 1]!.node.id, 'start');
      return;
    }
    if (e.key === 'Backspace' && el.selectionStart === 0 && el.selectionEnd === 0 && node.content === '') {
      const row = rows[idx];
      if (row && !row.hasChildren && rows.length > 1) {
        e.preventDefault();
        await guard(() => doDelete(node.id));
      }
      return;
    }
    if (e.key === 'Escape') {
      el.blur();
    }
  };

  const onContent = async (id: string, value: string) => {
    // typing "[] " at the start turns the bullet into a task (quick capture)
    if (value.startsWith('[] ')) {
      await store.updateNode(id, { content: value.slice(3), nodeType: 'task' });
    } else {
      await store.updateNode(id, { content: value });
    }
    changed();
  };

  /* ------------------------------------------------------------ drag & drop */
  const zoneFor = (e: DragEvent): DropZone => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside';
  };
  const onDragOver = (e: DragEvent, id: string) => {
    if (!dragId || !nodes) return;
    const zone = zoneFor(e);
    if (!planDrop(nodes, dragId, id, zone)) {
      setDrop(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (drop?.id !== id || drop.zone !== zone) setDrop({ id, zone });
  };
  const onDrop = async (e: DragEvent, id: string) => {
    e.preventDefault();
    if (!dragId || !nodes) return;
    const plan = planDrop(nodes, dragId, id, zoneFor(e));
    setDragId(null);
    setDrop(null);
    if (plan) await run(() => store.moveTo(dragId, plan));
  };

  /* ------------------------------------------------------------ toolbar for the selected bullet */
  const target = activeId ?? selectedId;
  const toolbar = (fn: (id: string) => Promise<unknown>) => async () => {
    if (!target) return;
    await run(() => fn(target));
    focusRow(target, 'end');
  };

  if (!nodes) return <p className="muted" role="status">Loading…</p>;

  return (
    <div className="outliner">
      {rows.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">Nothing here yet</p>
          <p className="muted">Everything you write is saved on this device first, so you can start even without a connection.</p>
          <button type="button" className="btn primary" onClick={addRoot}>Write your first bullet</button>
        </div>
      ) : (
        <>
          <ul className="rows" role="list" aria-label="Bullets for this day">
            {rows.map((r) => (
              <NodeRow
                key={r.node.id}
                node={r.node}
                depth={r.depth}
                hasChildren={r.hasChildren}
                collapsed={r.collapsed}
                active={activeId === r.node.id}
                selected={selectedId === r.node.id}
                highlight={highlightId === r.node.id}
                dragging={dragId === r.node.id}
                dropZone={drop?.id === r.node.id ? drop.zone : null}
                focusTick={focusTick}
                locked={busy}
                caretRef={caretRef}
                linkTarget={r.node.linkTargetId ? byId.get(r.node.linkTargetId) ?? null : null}
                onActivate={(id) => { caretRef.current = 'end'; setActiveId(id); onSelect(id); }}
                onSelect={(id) => onSelect(selectedId === id ? null : id)}
                onBlur={(id) => setActiveId((cur) => (cur === id ? null : cur))}
                onContent={onContent}
                onKeyDown={onKeyDown}
                onToggleDone={(id, done) => void run(() => store.updateNode(id, { done }))}
                onToggleCollapse={(id) => void run(() => store.updateNode(id, { collapsed: !r.collapsed }))}
                onType={(id, t: NodeType) => void run(() => store.updateNode(id, { nodeType: t }))}
                onPickLink={setLinkFor}
                onDragStart={(e, id) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDragId(id); }}
                onDragEnd={() => { setDragId(null); setDrop(null); }}
                onDragOver={onDragOver}
                onDrop={(e, id) => void onDrop(e, id)}
              />
            ))}
          </ul>

          <div className="row-tools" role="toolbar" aria-label="Edit selected bullet">
            <button type="button" className="btn" onClick={addRoot}>＋ Add bullet</button>
            {(['outdent', 'indent'] as const).map((k) => (
              <button key={k} type="button" className="btn" disabled={!target} onMouseDown={(e) => e.preventDefault()} onClick={toolbar((id) => store[k](id))} title={k === 'indent' ? 'Indent (Tab)' : 'Outdent (Shift+Tab)'}>
                {k === 'indent' ? '⇥ Indent' : '⇤ Outdent'}
              </button>
            ))}
            {(['up', 'down'] as const).map((d) => (
              <button key={d} type="button" className="btn" disabled={!target} onMouseDown={(e) => e.preventDefault()} onClick={toolbar((id) => store.move(id, d))} title={d === 'up' ? 'Move up (Alt+↑)' : 'Move down (Alt+↓)'}>
                {d === 'up' ? '▲ Up' : '▼ Down'}
              </button>
            ))}
            <button type="button" className="btn danger" disabled={!target} onMouseDown={(e) => e.preventDefault()} onClick={() => target && void requestDelete(target)}>🗑 Delete</button>
          </div>
          <details className="shortcuts">
            <summary>Keyboard shortcuts</summary>
            <ul>
              <li><kbd>Enter</kbd> new bullet (splits at the cursor) · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line</li>
              <li><kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> indent / outdent</li>
              <li><kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> move bullet · <kbd>↑</kbd> / <kbd>↓</kbd> move between bullets</li>
              <li><kbd>Ctrl/⌘</kbd>+<kbd>Enter</kbd> toggle task done · <kbd>Ctrl/⌘</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> collapse / expand</li>
              <li><kbd>Backspace</kbd> on an empty bullet deletes it · type <kbd>[]</kbd> + space to make a task</li>
            </ul>
          </details>
        </>
      )}

      {confirm && (
        <ConfirmDialog
          title="Delete this bullet?"
          body={`This also deletes ${confirm.count - 1} nested bullet${confirm.count - 1 === 1 ? '' : 's'}. This can’t be undone.`}
          confirmLabel={`Delete ${confirm.count} bullet${confirm.count === 1 ? '' : 's'}`}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void doDelete(confirm.id)}
        />
      )}
      {linkFor && (
        <LinkPicker
          excludeId={linkFor}
          onClose={() => setLinkFor(null)}
          onPick={(targetId) => { setLinkFor(null); void run(() => store.updateNode(linkFor, { linkTargetId: targetId })); }}
        />
      )}
    </div>
  );
}
