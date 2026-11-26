import { useEffect, useRef, useState } from 'react';
import { todayKey } from '@dks/shared';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Month grid (Mon–Sun). Today is outlined, the selected day is filled, days that have notes carry a dot. */
export function DatePicker({ value, withContent, onPick, onClose }: { value: string; withContent: Set<string>; onPick(d: string): void; onClose(): void }) {
  const [ym, setYm] = useState(() => ({ y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) }));
  const ref = useRef<HTMLDivElement>(null);
  const today = todayKey();

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const click = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', click);
    ref.current?.querySelector<HTMLElement>('button[aria-pressed="true"], button.day')?.focus();
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', click); };
  }, [onClose]);

  const offset = (new Date(ym.y, ym.m - 1, 1).getDay() + 6) % 7;
  const days = new Date(ym.y, ym.m, 0).getDate();
  const cells: Array<number | null> = [...Array(offset).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const shift = (d: number) => setYm((c) => { const t = new Date(c.y, c.m - 1 + d, 1); return { y: t.getFullYear(), m: t.getMonth() + 1 }; });
  const key = (d: number) => `${ym.y}-${String(ym.m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  return (
    <div className="datepicker" role="dialog" aria-label="Choose a date" ref={ref}>
      <div className="dp-head">
        <button type="button" className="btn ghost" onClick={() => shift(-1)} aria-label="Previous month">‹</button>
        <strong aria-live="polite">{MONTHS[ym.m - 1]} {ym.y}</strong>
        <button type="button" className="btn ghost" onClick={() => shift(1)} aria-label="Next month">›</button>
      </div>
      <div className="dp-grid" role="group" aria-label="Days of the month">
        {DOW.map((d) => <span key={d} className="dow" aria-hidden="true">{d}</span>)}
        {cells.map((d, i) => d === null ? <span key={`e${i}`} /> : (
          <button
            key={d}
            type="button"
            className={`day${key(d) === today ? ' today' : ''}${key(d) === value ? ' sel' : ''}`}
            aria-pressed={key(d) === value}
            aria-current={key(d) === today ? 'date' : undefined}
            aria-label={`${d} ${MONTHS[ym.m - 1]} ${ym.y}${withContent.has(key(d)) ? ', has notes' : ''}${key(d) === today ? ', today' : ''}`}
            onClick={() => onPick(key(d))}
          >
            {d}
            {withContent.has(key(d)) && <i className="dot" aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div className="dp-foot">
        <button type="button" className="btn" onClick={() => onPick(today)}>Today</button>
        <span className="muted small">● = has notes</span>
      </div>
    </div>
  );
}
