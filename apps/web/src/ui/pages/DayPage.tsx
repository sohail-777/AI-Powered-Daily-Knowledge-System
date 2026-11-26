import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { addDays, formatLongDate, isDateKey, todayKey } from '@dks/shared';
import { useApp } from '../../state/app';
import { Outliner } from '../components/Outliner';
import { DatePicker } from '../components/DatePicker';
import { AiPanel } from '../components/AiPanel';

export function DayRoute() {
  const { date } = useParams();
  if (!date || !isDateKey(date)) return <Navigate to={`/day/${todayKey()}`} replace />;
  return <DayView key={date} date={date} />;
}

function DayView({ date }: { date: string }) {
  const { store, engine } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [ai, setAi] = useState(false);
  const withContent = useLiveQuery(() => store.datesWithContent(), [store], new Set<string>()) ?? new Set<string>();
  const highlightId = params.get('node');
  const today = todayKey();

  // "today" always exists: opening it creates the page (idempotently) and queues it for sync
  useEffect(() => {
    if (date === today) void store.ensureNote(date, { announce: true }).then(() => engine.notifyLocalChange());
  }, [date, today, store, engine]);

  // the highlight is a one-shot pointer (from search / links); drop it from the URL after a moment
  useEffect(() => {
    if (!highlightId) return;
    const t = setTimeout(() => { params.delete('node'); setParams(params, { replace: true }); }, 2500);
    return () => clearTimeout(t);
  }, [highlightId, params, setParams]);

  const go = (d: string) => nav(`/day/${d}`);

  return (
    <div className={`day-layout${ai ? ' with-ai' : ''}`}>
      <section className="day" aria-labelledby="day-title">
        <div className="day-head">
          <div className="day-nav" role="group" aria-label="Change day">
            <button type="button" className="btn" onClick={() => go(addDays(date, -1))} aria-label="Previous day">‹</button>
            <button type="button" className="btn" onClick={() => go(today)} disabled={date === today}>Today</button>
            <button type="button" className="btn" onClick={() => go(addDays(date, 1))} aria-label="Next day">›</button>
          </div>
          <div className="day-title-wrap">
            <h1 id="day-title">{formatLongDate(date)}</h1>
            <button type="button" className="btn ghost" aria-haspopup="dialog" aria-expanded={picker} onClick={() => setPicker((v) => !v)}>📅 Pick a date</button>
            {picker && <DatePicker value={date} withContent={withContent} onPick={(d) => { setPicker(false); go(d); }} onClose={() => setPicker(false)} />}
          </div>
          <button type="button" className={`btn${ai ? ' primary' : ''}`} aria-pressed={ai} onClick={() => setAi((v) => !v)}>✨ AI assistant</button>
        </div>
        <Outliner date={date} highlightId={highlightId} selectedId={selectedId} onSelect={setSelectedId} />
      </section>
      {ai && <AiPanel date={date} selectedId={selectedId} onClose={() => setAi(false)} />}
    </div>
  );
}
