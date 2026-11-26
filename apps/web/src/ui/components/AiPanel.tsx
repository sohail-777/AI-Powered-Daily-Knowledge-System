import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { LIMITS, TAG_CATEGORIES, type StructuredExtraction } from '@dks/shared';
import { useApp, useSyncStatus } from '../../state/app';
import { ApiError, NetworkError, type AIConfig, type AIFault } from '../../sync/remoteApi';
import { toOutlineText } from '../../domain/outline';
import {
  proposalToBullet, proposalsFromExtraction, summaryProposal, type ItemProposal, type ProposalStatus, type TagProposal,
} from '../../ai/proposals';

type Kind = 'summarize' | 'extract' | 'tags';
type Run = { phase: 'idle' } | { phase: 'running' } | { phase: 'ready'; cached: boolean } | { phase: 'error'; message: string; code: string };
const IDLE: Run = { phase: 'idle' };
const LABEL: Record<Kind, string> = { summarize: 'Summarise', extract: 'Extract tasks & decisions', tags: 'Suggest tags' };

const STATUS_TEXT: Record<ProposalStatus, string> = { proposed: 'Proposed', accepted: 'Accepted', dismissed: 'Dismissed', applied: 'Applied' };

function errorText(e: unknown): { message: string; code: string } {
  if (e instanceof NetworkError) return { code: 'OFFLINE', message: 'You’re offline. AI needs a connection. Your notes are unaffected, and you can retry when you’re back online.' };
  if (e instanceof ApiError) return { code: e.code, message: e.message };
  return { code: 'UNKNOWN', message: 'Something went wrong. Your notes are unaffected.' };
}

export function AiPanel({ date, selectedId, onClose }: { date: string; selectedId: string | null; onClose(): void }) {
  const { api, store, engine } = useApp();
  const status = useSyncStatus();
  const nodes = useLiveQuery(() => store.dayNodes(date), [store, date], []) ?? [];

  const [cfg, setCfg] = useState<AIConfig | null>(null);
  const [scope, setScope] = useState<'day' | 'bullet'>(selectedId ? 'bullet' : 'day');
  const [fault, setFault] = useState<AIFault>('none');
  const [runs, setRuns] = useState<Record<Kind, Run>>({ summarize: IDLE, extract: IDLE, tags: IDLE });
  const [summary, setSummary] = useState<ReturnType<typeof summaryProposal> | null>(null);
  const [items, setItems] = useState<ItemProposal[]>([]);
  const [tags, setTags] = useState<TagProposal[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const outputIds = useRef<Partial<Record<Kind, string>>>({});

  useEffect(() => { api.aiConfig().then(setCfg).catch(() => setCfg(null)); }, [api, status.online]);
  useEffect(() => { if (!selectedId && scope === 'bullet') setScope('day'); }, [selectedId, scope]);

  const effectiveScope = scope === 'bullet' && selectedId ? 'bullet' : 'day';
  const input = useMemo(() => toOutlineText(nodes, effectiveScope === 'bullet' ? selectedId : null).slice(0, LIMITS.aiInputMax), [nodes, effectiveScope, selectedId]);
  const tooLong = useMemo(() => toOutlineText(nodes, effectiveScope === 'bullet' ? selectedId : null).length > LIMITS.aiInputMax, [nodes, effectiveScope, selectedId]);

  // when the text being analysed changes, proposals made from older text are stale
  // (changes caused by applying a suggestion do not count: ignoreChangesUntil covers the live-query echo of our own write)
  const lastInput = useRef(input);
  const ignoreChangesUntil = useRef(0);
  useEffect(() => {
    if (lastInput.current !== input && Date.now() > ignoreChangesUntil.current && (summary || items.length || tags.length)) {
      setNotice('The note changed since these suggestions were made. Run the action again for fresh ones.');
    }
    lastInput.current = input;
  }, [input, summary, items.length, tags.length]);

  const setRun = (k: Kind, r: Run) => setRuns((s) => ({ ...s, [k]: r }));

  async function run(kind: Kind) {
    if (!input.trim()) return;
    setRun(kind, { phase: 'running' });
    setNotice(null);
    try {
      const out = await api.ai(kind, { noteDate: date, input, sourceNodeId: effectiveScope === 'bullet' ? selectedId : null }, fault);
      outputIds.current[kind] = out.id;
      if (kind === 'summarize') setSummary(summaryProposal((out.output as { summary: string }).summary));
      else if (kind === 'extract') setItems((cur) => [...cur.filter((c) => c.kind === 'summary'), ...proposalsFromExtraction(out.output as StructuredExtraction)]);
      else setTags(((out.output as { tags: string[] }).tags).map((name) => ({ name, status: 'proposed' as const })));
      setRun(kind, { phase: 'ready', cached: out.cached });
    } catch (e) {
      setRun(kind, { phase: 'error', ...errorText(e) });
    }
  }

  const patchItem = (id: string, patch: { title?: string; text?: string; owner?: string; due?: string }) =>
    setItems((cur) => cur.map((p) => (p.id === id ? ({ ...p, ...patch, edited: true } as ItemProposal) : p)));
  const setItemStatus = (id: string, s: ProposalStatus) => setItems((cur) => cur.map((p) => (p.id === id ? { ...p, status: s } : p)));

  const acceptedItems = items.filter((p) => p.status === 'accepted');
  const acceptedTags = tags.filter((t) => t.status === 'accepted');
  const acceptedCount = acceptedItems.length + acceptedTags.length + (summary?.status === 'accepted' ? 1 : 0);

  const tagTargets = effectiveScope === 'bullet' && selectedId ? [selectedId] : nodes.filter((n) => n.parentId === null && n.content.trim()).map((n) => n.id);

  async function applySelected() {
    ignoreChangesUntil.current = Date.now() + 2000;
    let made = 0;
    const toCreate: Array<{ p: ItemProposal; aiOutputId: string | null }> = [];
    if (summary?.status === 'accepted') toCreate.push({ p: summary, aiOutputId: outputIds.current.summarize ?? null });
    for (const p of acceptedItems) toCreate.push({ p, aiOutputId: outputIds.current.extract ?? null });
    if (toCreate.length) {
      await store.createMany(date, toCreate.map(({ p, aiOutputId }) => ({ ...proposalToBullet(p), aiOutputId })));
      made = toCreate.length;
    }
    let tagged = 0;
    if (acceptedTags.length && tagTargets.length) {
      await store.addTags(tagTargets, acceptedTags.map((t) => t.name), outputIds.current.tags ?? null);
      tagged = acceptedTags.length;
    }
    if (summary?.status === 'accepted') setSummary({ ...summary, status: 'applied' });
    setItems((cur) => cur.map((p) => (p.status === 'accepted' ? { ...p, status: 'applied' } : p)));
    setTags((cur) => cur.map((t) => (t.status === 'accepted' && tagTargets.length ? { ...t, status: 'applied' } : t)));
    engine.notifyLocalChange();
    setNotice(`Applied ${made} bullet${made === 1 ? '' : 's'}${tagged ? ` and ${tagged} tag${tagged === 1 ? '' : 's'} on ${tagTargets.length} bullet${tagTargets.length === 1 ? '' : 's'}` : ''}. Your original text was not changed.`);
  }

  const offline = !status.online;
  const anyRunning = Object.values(runs).some((r) => r.phase === 'running');

  return (
    <aside className="ai-panel" aria-label="AI assistant">
      <header className="ai-head">
        <div>
          <h2>✨ AI assistant</h2>
          <p className="muted small">Suggested by AI. Review and edit before anything is added to your notes.</p>
        </div>
        <button type="button" className="btn ghost" onClick={onClose} aria-label="Close AI panel">✕</button>
      </header>

      <div className="ai-controls">
        <span className="chip">{cfg ? `Provider: ${cfg.provider}${cfg.provider === 'mock' ? ' (offline demo, rule-based)' : cfg.model ? ` · ${cfg.model}` : ''}` : 'Provider: unavailable'}</span>
        <label className="inline">
          <span>Analyse</span>
          <select value={effectiveScope} onChange={(e) => setScope(e.target.value as 'day' | 'bullet')}>
            <option value="day">Whole day</option>
            <option value="bullet" disabled={!selectedId}>Selected bullet + children</option>
          </select>
        </label>
        {cfg?.faultInjection && (
          <label className="inline" title="Demo only: makes the mock provider misbehave so you can see error handling">
            <span>Simulate</span>
            <select value={fault} onChange={(e) => setFault(e.target.value as AIFault)}>
              <option value="none">Normal</option>
              <option value="error">Provider error</option>
              <option value="timeout">Timeout (waits {Math.round((cfg.timeoutMs ?? 8000) / 1000)}s)</option>
              <option value="invalid">Invalid output</option>
            </select>
          </label>
        )}
      </div>

      <div className="ai-cols">
        <section className="ai-original" aria-labelledby="ai-orig">
          <h3 id="ai-orig">Original note <span className="chip ok">never changed by AI</span></h3>
          {input ? <pre>{input}</pre> : <p className="muted">Nothing to analyse yet. Write a few bullets first.</p>}
          {tooLong && <p className="muted small">Long note: only the first {LIMITS.aiInputMax.toLocaleString()} characters are sent.</p>}
        </section>

        <section className="ai-suggestions" aria-labelledby="ai-sugg">
          <h3 id="ai-sugg">Suggestions</h3>
          <div className="ai-actions">
            {(Object.keys(LABEL) as Kind[]).map((k) => (
              <button key={k} type="button" className="btn" disabled={!input.trim() || offline || anyRunning} onClick={() => void run(k)}>
                {runs[k].phase === 'running' ? '…' : ''}{LABEL[k]}
              </button>
            ))}
            <button type="button" className="btn primary" disabled={!input.trim() || offline || anyRunning} onClick={() => void (async () => { for (const k of ['summarize', 'extract', 'tags'] as Kind[]) await run(k); })()}>Run all</button>
          </div>
          {offline && <p className="muted small" role="status">AI needs a connection. Everything else keeps working offline.</p>}

          <div aria-live="polite">
            {(Object.keys(runs) as Kind[]).map((k) => {
              const r = runs[k];
              if (r.phase === 'running') return <p key={k} className="running" role="status"><span className="spinner" aria-hidden="true" /> {LABEL[k]}… asking the provider (your notes stay editable)</p>;
              if (r.phase === 'error') return (
                <div key={k} className="error-box" role="alert">
                  <p><strong>{LABEL[k]} didn’t work.</strong> {r.message}</p>
                  <button type="button" className="btn" onClick={() => void run(k)} disabled={offline || anyRunning}>Retry</button>
                </div>
              );
              if (r.phase === 'ready' && r.cached) return <p key={k} className="muted small">{LABEL[k]}: same text as before, so the earlier result was reused (no new AI call).</p>;
              return null;
            })}
          </div>
          {notice && <p className="notice" role="status">{notice}</p>}

          {summary && (
            <Card title="Summary" status={summary.status} edited={summary.edited}
              onAccept={() => setSummary({ ...summary, status: summary.status === 'accepted' ? 'proposed' : 'accepted' })}
              onDismiss={() => setSummary(null)}>
              <label className="field"><span className="sr-only">Summary text</span>
                <textarea rows={4} value={summary.text} disabled={summary.status === 'applied'} onChange={(e) => setSummary({ ...summary, text: e.target.value, edited: true })} />
              </label>
            </Card>
          )}

          {items.filter((p) => p.kind !== 'summary' && p.status !== 'dismissed').map((p) => (
            <Card key={p.id} title={p.kind === 'task' ? 'Task' : p.kind === 'decision' ? 'Decision' : 'Follow-up'} status={p.status} edited={p.edited}
              onAccept={() => setItemStatus(p.id, p.status === 'accepted' ? 'proposed' : 'accepted')} onDismiss={() => setItemStatus(p.id, 'dismissed')}>
              {p.kind === 'task' && (
                <>
                  <Field label="Task" value={p.title} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { title: v })} />
                  <div className="two"><Field label="Owner" value={p.owner} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { owner: v })} /><Field label="Due" value={p.due} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { due: v })} /></div>
                  {p.dueDate && <p className="muted small">Resolves to {p.dueDate}</p>}
                </>
              )}
              {p.kind === 'decision' && <Field label="Decision" value={p.text} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { text: v })} />}
              {p.kind === 'followup' && (
                <>
                  <Field label="Follow-up" value={p.text} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { text: v })} />
                  <div className="two"><Field label="Owner" value={p.owner} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { owner: v })} /><Field label="Due" value={p.due} disabled={p.status === 'applied'} onChange={(v) => patchItem(p.id, { due: v })} /></div>
                </>
              )}
            </Card>
          ))}
          {runs.extract.phase === 'ready' && items.filter((p) => p.kind !== 'summary').length === 0 && <p className="muted">No tasks, decisions or follow-ups found in this text.</p>}

          {(tags.length > 0 || runs.tags.phase === 'ready') && (
            <div className="card">
              <div className="card-head"><strong>Tags</strong><span className="chip">{tags.length ? 'Proposed' : 'None found'}</span></div>
              {tags.length === 0 ? <p className="muted">No category matched this text.</p> : (
                <>
                  <ul className="tag-choices">
                    {tags.map((t) => (
                      <li key={t.name}>
                        <button type="button" className={`tag-toggle ${t.status}`} aria-pressed={t.status === 'accepted' || t.status === 'applied'} disabled={t.status === 'applied'}
                          onClick={() => setTags((cur) => cur.map((x) => (x.name === t.name ? { ...x, status: x.status === 'accepted' ? 'proposed' : 'accepted' } : x)))}>
                          {t.status === 'accepted' || t.status === 'applied' ? '✓ ' : ''}#{t.name} <span className="sr-only">{STATUS_TEXT[t.status]}</span>
                        </button>
                        {t.status === 'proposed' && <button type="button" className="mini" aria-label={`Dismiss tag ${t.name}`} onClick={() => setTags((cur) => cur.filter((x) => x.name !== t.name))}>✕</button>}
                      </li>
                    ))}
                  </ul>
                  <label className="inline"><span>Add another</span>
                    <select value="" onChange={(e) => { const v = e.target.value; if (v && !tags.some((t) => t.name === v)) setTags((c) => [...c, { name: v, status: 'accepted' }]); }}>
                      <option value="">Choose…</option>
                      {TAG_CATEGORIES.filter((c) => !tags.some((t) => t.name === c)).map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </label>
                  <p className="muted small">Will be added to {tagTargets.length} bullet{tagTargets.length === 1 ? '' : 's'}{effectiveScope === 'bullet' ? ' (the selected one)' : ' (top-level bullets of this day)'}.</p>
                </>
              )}
            </div>
          )}
        </section>
      </div>

      <footer className="ai-apply">
        <span className="muted small">Nothing is saved to your notes until you press Apply.</span>
        <button type="button" className="btn primary" disabled={acceptedCount === 0} onClick={() => void applySelected()}>Apply selected ({acceptedCount})</button>
      </footer>
    </aside>
  );
}

function Field({ label, value, onChange, disabled }: { label: string; value: string; onChange(v: string): void; disabled?: boolean }) {
  return (
    <label className="field"><span>{label}</span><input value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} /></label>
  );
}

function Card({ title, status, edited, onAccept, onDismiss, children }: { title: string; status: ProposalStatus; edited: boolean; onAccept(): void; onDismiss(): void; children: React.ReactNode }) {
  return (
    <div className={`card ${status}`} data-status={status}>
      <div className="card-head">
        <strong>{title}</strong>
        <span className="chip">{STATUS_TEXT[status]}{edited && status !== 'applied' ? ' · edited' : ''}</span>
      </div>
      {children}
      {status !== 'applied' && (
        <div className="card-actions">
          <button type="button" className={`btn${status === 'accepted' ? ' primary' : ''}`} aria-pressed={status === 'accepted'} onClick={onAccept}>{status === 'accepted' ? '✓ Accepted (undo)' : 'Accept'}</button>
          <button type="button" className="btn" onClick={onDismiss}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
