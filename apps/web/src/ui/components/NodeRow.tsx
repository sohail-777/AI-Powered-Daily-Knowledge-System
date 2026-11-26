import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { NODE_TYPES, NODE_TYPE_META, type NodeType } from '@dks/shared';
import type { LocalNode } from '../../data/localDb';
import { Markdown } from '../../domain/markdown';
import type { DropZone } from '../../domain/outline';

export interface NodeRowProps {
  node: LocalNode;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  active: boolean;
  selected: boolean;
  highlight: boolean;
  dragging: boolean;
  dropZone: DropZone | null;
  focusTick: number;
  locked: boolean;
  caretRef: { current: number | 'start' | 'end' };
  linkTarget: LocalNode | null;
  onActivate(id: string): void;
  onSelect(id: string): void;
  onBlur(id: string): void;
  onContent(id: string, value: string): void;
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>, node: LocalNode): void;
  onToggleDone(id: string, done: boolean): void;
  onToggleCollapse(id: string): void;
  onType(id: string, t: NodeType): void;
  onPickLink(id: string): void;
  onDragStart(e: DragEvent, id: string): void;
  onDragEnd(): void;
  onDragOver(e: DragEvent, id: string): void;
  onDrop(e: DragEvent, id: string): void;
}

export function NodeRow(p: NodeRowProps) {
  const { node } = p;
  const ta = useRef<HTMLTextAreaElement>(null);
  const meta = NODE_TYPE_META[node.nodeType];

  // The textarea is driven by a synchronous local draft. Binding it straight to the (asynchronous) IndexedDB live query
  // would make the caret jump and drop characters while typing. The draft re-syncs from storage whenever the row is not being edited.
  const [doneLocal, setDoneLocal] = useState(node.done);
  useEffect(() => setDoneLocal(node.done), [node.done]);
  const [draft, setDraft] = useState(node.content);
  useEffect(() => {
    if (!p.active) setDraft(node.content);
  }, [node.content, p.active]);
  useLayoutEffect(() => {
    if (p.active) setDraft(node.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.active]);

  // focus + caret when this row becomes the editing row (or a structural command asks to re-focus it)
  useLayoutEffect(() => {
    const el = ta.current;
    if (!p.active || !el) return;
    el.focus({ preventScroll: false });
    const c = p.caretRef.current;
    const pos = c === 'end' ? el.value.length : c === 'start' ? 0 : Math.min(c, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [p.active, p.focusTick, p.caretRef]);

  // auto-grow
  useLayoutEffect(() => {
    const el = ta.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [draft, node.content, p.active]);

  const cls = ['row', `type-${node.nodeType}`, p.selected && 'selected', p.active && 'active', p.highlight && 'flash', p.dragging && 'dragging', p.dropZone && `drop-${p.dropZone}`, node.done && node.nodeType === 'task' && 'is-done']
    .filter(Boolean)
    .join(' ');

  return (
    <li className={cls} data-node-id={node.id} data-depth={p.depth} aria-level={p.depth + 1} style={{ ['--depth' as string]: p.depth }} onDragOver={(e) => p.onDragOver(e, node.id)} onDrop={(e) => p.onDrop(e, node.id)}>
      <span className="guides" aria-hidden="true">
        {Array.from({ length: p.depth }, (_, i) => <i key={i} />)}
      </span>
      <button type="button" className="handle" draggable aria-label="Drag to reorder" title="Drag to reorder (or Alt+↑ / Alt+↓)" onDragStart={(e) => p.onDragStart(e, node.id)} onDragEnd={p.onDragEnd} tabIndex={-1}>⋮⋮</button>
      {p.hasChildren ? (
        <button type="button" className="chev" aria-expanded={!p.collapsed} aria-label={p.collapsed ? 'Expand children' : 'Collapse children'} onClick={() => p.onToggleCollapse(node.id)}>{p.collapsed ? '▸' : '▾'}</button>
      ) : (
        <span className="chev-space" aria-hidden="true" />
      )}
      <button type="button" className={`bullet${p.collapsed ? ' bullet-collapsed' : ''}`} aria-label={`Select bullet${p.selected ? ' (selected)' : ''}`} aria-pressed={p.selected} onClick={() => p.onSelect(node.id)}>
        <span aria-hidden="true">●</span>
      </button>
      {node.nodeType === 'task' && (
        <input type="checkbox" className="check" checked={doneLocal} aria-label={`Mark "${node.content || 'task'}" done`} onChange={(e) => { setDoneLocal(e.target.checked); p.onToggleDone(node.id, e.target.checked); }} />
      )}

      <div className="content">
        {p.active ? (
          <textarea
            ref={ta}
            rows={1}
            readOnly={p.locked}
            className="editor"
            value={draft}
            aria-label="Bullet text"
            placeholder="Type here…"
            spellCheck
            onChange={(e) => { const v = e.target.value; setDraft(v.startsWith('[] ') ? v.slice(3) : v); p.onContent(node.id, v); }}
            onKeyDown={(e) => p.onKeyDown(e, node)}
            onBlur={() => p.onBlur(node.id)}
          />
        ) : (
          <div
            className={`md${node.content ? '' : ' empty'}`}
            tabIndex={0}
            role="textbox"
            aria-readonly="true"
            aria-label={node.content ? `Bullet: ${node.content}. Press Enter to edit.` : 'Empty bullet. Press Enter to edit.'}
            onFocus={(e) => { if (e.target === e.currentTarget) p.onActivate(node.id); }}
            onClick={(e) => { if ((e.target as HTMLElement).closest('a')) return; p.onActivate(node.id); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); p.onActivate(node.id); } }}
          >
            {node.content ? <Markdown text={node.content} /> : <span className="placeholder">Empty bullet</span>}
          </div>
        )}

        {(node.tags.length > 0 || node.aiOutputId || node.nodeType === 'link') && (
          <div className="meta-line">
            {node.nodeType === 'link' && (
              p.linkTarget ? (
                <Link className="link-chip" to={`/day/${p.linkTarget.noteDate}?node=${p.linkTarget.id}`} title="Open the linked bullet">
                  ↗ {p.linkTarget.noteDate}: {p.linkTarget.content.slice(0, 60) || '(empty)'}
                </Link>
              ) : (
                <button type="button" className="link-chip pick" onClick={() => p.onPickLink(node.id)}>↗ {node.linkTargetId ? 'Linked bullet unavailable · choose another' : 'Choose a bullet to link to…'}</button>
              )
            )}
            {node.nodeType === 'link' && p.linkTarget && <button type="button" className="mini" onClick={() => p.onPickLink(node.id)} aria-label="Change link target">change</button>}
            {node.tags.map((t) => <span key={t} className="tag">#{t}</span>)}
            {node.aiOutputId && <span className="ai-badge" title="Created or tagged from a reviewed AI suggestion">✨ AI</span>}
          </div>
        )}
      </div>

      <label className={`type-chip type-${node.nodeType}`}>
        <span className="sr-only">Bullet type</span>
        <span aria-hidden="true">{meta.icon}</span>
        <select value={node.nodeType} aria-label={`Bullet type: ${meta.label}`} onChange={(e) => p.onType(node.id, e.target.value as NodeType)}>
          {NODE_TYPES.map((t) => <option key={t} value={t}>{NODE_TYPE_META[t].label}</option>)}
        </select>
      </label>
    </li>
  );
}
