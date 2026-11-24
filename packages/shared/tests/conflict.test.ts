import { describe, expect, it } from 'vitest';
import { decideField, nextTimestamp } from '../src/conflict';

const stored = { ts: 1000, dev: 'devA', ver: 5 };

describe('decideField (per-field conflict rule)', () => {
  it('applies when there is no stored value', () => {
    expect(decideField({ baseVersion: 0, stored: undefined, incoming: { ts: 1, dev: 'x' }, sameValue: false })).toEqual({ apply: true, conflict: null });
  });

  it('applies without conflict when the op was made after seeing the stored version (causal)', () => {
    // even if the client clock is behind
    expect(decideField({ baseVersion: 5, stored, incoming: { ts: 10, dev: 'devB' }, sameValue: false })).toEqual({ apply: true, conflict: null });
  });

  it('applies without conflict when the same device wrote the stored value', () => {
    expect(decideField({ baseVersion: 0, stored, incoming: { ts: 2000, dev: 'devA' }, sameValue: false })).toEqual({ apply: true, conflict: null });
  });

  it('concurrent + identical values converge silently', () => {
    expect(decideField({ baseVersion: 3, stored, incoming: { ts: 2000, dev: 'devB' }, sameValue: true })).toEqual({ apply: false, conflict: null });
  });

  it('concurrent + different: later timestamp wins, stored value is the loser', () => {
    expect(decideField({ baseVersion: 3, stored, incoming: { ts: 2000, dev: 'devB' }, sameValue: false })).toEqual({ apply: true, conflict: { loser: 'stored' } });
  });

  it('concurrent + different: earlier timestamp loses, incoming value is the loser', () => {
    expect(decideField({ baseVersion: 3, stored, incoming: { ts: 500, dev: 'devB' }, sameValue: false })).toEqual({ apply: false, conflict: { loser: 'incoming' } });
  });

  it('equal timestamps are decided by device id so the outcome is deterministic', () => {
    expect(decideField({ baseVersion: 3, stored, incoming: { ts: 1000, dev: 'devZ' }, sameValue: false }).apply).toBe(true);
    expect(decideField({ baseVersion: 3, stored, incoming: { ts: 1000, dev: 'dev0' }, sameValue: false }).apply).toBe(false);
  });
});

describe('nextTimestamp', () => {
  it('is strictly increasing even if the clock stands still or goes back', () => {
    expect(nextTimestamp(100, 100)).toBe(101);
    expect(nextTimestamp(100, 50)).toBe(101);
    expect(nextTimestamp(100, 500)).toBe(500);
  });
});
