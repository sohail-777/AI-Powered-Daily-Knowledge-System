/**
 * Fractional indexing for sibling order.
 *
 * Each node stores a `position` string. Siblings are ordered by (position, id) using plain byte-wise
 * comparison (Postgres column uses COLLATE "C"). Inserting between two siblings generates one new key and never
 * rewrites the neighbours, so reorder = a single-row update and two devices reordering different nodes never
 * conflict. Base-62 digits in ASCII order: 0-9 < A-Z < a-z. Keys never end in '0'.
 *
 * Algorithm: midpoint of two base-62 fractions (after the well-known approach by David Greenspan, also used by
 * rocicorp/fractional-indexing; reimplemented here without the integer prefix because we only need keys between
 * existing siblings, at the start or at the end).
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

export const POSITION_RE = /^[0-9A-Za-z]+$/;

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`fractional: ${a} >= ${b}`);
  if (a.endsWith('0') || (b !== null && b.endsWith('0'))) throw new Error('fractional: key ends with 0');
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : BASE;
  if (digitB - digitA > 1) {
    return DIGITS[Math.round(0.5 * (digitA + digitB))]!;
  }
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[digitA]! + midpoint(a.slice(1), null);
}

/** Returns a key strictly between `a` and `b`. Use null for "no neighbour on that side". */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && !POSITION_RE.test(a)) throw new Error('fractional: invalid key a');
  if (b !== null && !POSITION_RE.test(b)) throw new Error('fractional: invalid key b');
  if (a === null && b === null) return 'V';
  if (a === null) return midpoint('', b);
  if (b === null) return midpoint(a, null);
  return midpoint(a, b);
}

/** n ascending keys between a and b (used when AI "Apply selected" appends several bullets at once). */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  const out: string[] = [];
  let prev = a;
  for (let i = 0; i < n; i++) {
    const k = keyBetween(prev, b);
    out.push(k);
    prev = k;
  }
  return out;
}

/** Total order used everywhere (client sort, server ORDER BY ... COLLATE "C"): position, then id as tie-break. */
export function compareSiblings(a: { position: string; id: string }, b: { position: string; id: string }): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
