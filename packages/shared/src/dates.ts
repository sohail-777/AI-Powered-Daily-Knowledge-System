/** Date helpers. A "date key" is a plain local calendar date, YYYY-MM-DD (device local time, see README). */
export const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateKey(v: string): boolean {
  if (!DATE_KEY_RE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayKey(now: Date = new Date()): string {
  return toDateKey(now);
}

/** Parses a date key into a Date at local noon (avoids DST edge cases). */
export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

export function addDays(key: string, n: number): string {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Resolves a due phrase relative to the note's date: "today", "tomorrow", "Friday", "next Monday".
 * A bare weekday means the next occurrence on or after the note date. Returns null if not understood.
 */
export function resolveDuePhrase(phrase: string, noteDate: string): string | null {
  const p = phrase.trim().toLowerCase();
  if (p === 'today' || p === 'eod' || p === 'end of day') return noteDate;
  if (p === 'tomorrow') return addDays(noteDate, 1);
  const m = /^(next\s+)?(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?$/.exec(p);
  if (!m) return null;
  const idx = WEEKDAYS.findIndex((w) => w.startsWith(m[2]!.slice(0, 3)));
  if (idx < 0) return null;
  const cur = fromDateKey(noteDate).getDay();
  let delta = (idx - cur + 7) % 7;
  if (m[1] && delta === 0) delta = 7; // "next Friday" said on a Friday means a week later
  return addDays(noteDate, delta);
}

export function formatLongDate(key: string, locale = 'en-US'): string {
  return fromDateKey(key).toLocaleDateString(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}
