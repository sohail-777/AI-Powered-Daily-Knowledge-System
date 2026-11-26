import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { NODE_TYPES, NODE_TYPE_META, TAG_CATEGORIES, type NodeType, type SearchHit } from '@dks/shared';
import { useApp, useSyncStatus } from '../../state/app';
import type { LocalNode } from '../../data/localDb';
import { runSearch } from '../../search/searchService';

function highlight(text: string, terms: string[]): ReactNode {
  const ts = terms.filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (ts.length === 0) return text;
  const parts = text.split(new RegExp(`(${ts.join('|')})`, 'gi'));
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <Fragment key={i}>{p}</Fragment>));
}

type State = { phase: 'idle' } | { phase: 'loading' } | { phase: 'done'; hits: SearchHit[]; source: 'server' | 'device' };

export function SearchPage() {
  const { store, api } = useApp();
  const status = useSyncStatus();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const type = params.get('type') ?? '';
  const tag = params.get('tag') ?? '';
  const [state, setState] = useState<State>({ phase: 'idle' });
  const all = useLiveQuery(() => store.liveNodes(), [store], [] as LocalNode[]) ?? [];
  const tagOptions = useMemo(() => [...new Set([...TAG_CATEGORIES, ...all.flatMap((n) => n.tags)])].sort((a, b) => a.localeCompare(b)), [all]);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const hasFilter = Boolean(q || from || to || type || tag);

  useEffect(() => {
    if (!hasFilter) { setState({ phase: 'idle' }); return; }
    let cancelled = false;
    setState({ phase: 'loading' });
    const t = setTimeout(async () => {
      const r = await runSearch(store, api, status.online, { q, from: from || undefined, to: to || undefined, type: (type || undefined) as NodeType | undefined, tag: tag || undefined, limit: 100 });
      if (!cancelled) setState({ phase: 'done', ...r });
    }, 200);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, from, to, type, tag, hasFilter, status.online, store, api]);

  const terms = q.split(/\s+/).filter(Boolean);

  return (
    <main className="page search-page">
      <h1>Search</h1>
      <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <label className="field grow"><span>Keyword</span><input type="search" value={q} onChange={(e) => set('q', e.target.value)} placeholder="Search your notes…" autoFocus /></label>
        <label className="field"><span>From</span><input type="date" value={from} onChange={(e) => set('from', e.target.value)} /></label>
        <label className="field"><span>To</span><input type="date" value={to} onChange={(e) => set('to', e.target.value)} /></label>
        <label className="field"><span>Type</span>
          <select value={type} onChange={(e) => set('type', e.target.value)}>
            <option value="">All types</option>
            {NODE_TYPES.map((t) => <option key={t} value={t}>{NODE_TYPE_META[t].icon} {NODE_TYPE_META[t].label}</option>)}
          </select>
        </label>
        <label className="field"><span>Tag</span>
          <select value={tag} onChange={(e) => set('tag', e.target.value)}>
            <option value="">Any tag</option>
            {tagOptions.map((t) => <option key={t} value={t}>#{t}</option>)}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => setParams(new URLSearchParams(), { replace: true })} disabled={!hasFilter}>Clear</button>
      </form>

      <div aria-live="polite" className="results" data-testid="search-results">
        {state.phase === 'idle' && <p className="muted">Type a word, or pick a date range, type or tag. Filters can be combined.</p>}
        {state.phase === 'loading' && <p className="muted" role="status">Searching…</p>}
        {state.phase === 'done' && (
          <>
            <p className="muted small">{state.hits.length} result{state.hits.length === 1 ? '' : 's'} · searched {state.source === 'server' ? 'on the server (PostgreSQL)' : 'on this device'}</p>
            {state.hits.length === 0 ? (
              <div className="empty-state">
                <p className="empty-title">No notes match</p>
                <p className="muted">Try a wider date range or remove a filter.</p>
                <button type="button" className="btn" onClick={() => setParams(new URLSearchParams(), { replace: true })}>Clear filters</button>
              </div>
            ) : (
              <ul className="hit-list">
                {state.hits.map((h) => (
                  <li key={h.nodeId}>
                    <Link className="hit" to={`/day/${h.noteDate}?node=${h.nodeId}`}>
                      <span className="hit-date">{h.noteDate}</span>
                      <span className={`type-chip static type-${h.nodeType}`}><span aria-hidden="true">{NODE_TYPE_META[h.nodeType].icon}</span> {NODE_TYPE_META[h.nodeType].label}</span>
                      <span className={`hit-text${h.done ? ' done' : ''}`}>{highlight(h.content || '(empty)', terms)}</span>
                      {h.tags.map((t) => <span key={t} className="tag">#{t}</span>)}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </main>
  );
}
