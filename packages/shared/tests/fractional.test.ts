import { describe, expect, it } from 'vitest';
import { compareSiblings, keyBetween, keysBetween } from '../src/fractional';

describe('fractional indexing', () => {
  it('first key when no neighbours', () => {
    expect(keyBetween(null, null)).toBe('V');
  });

  it('generates keys strictly between neighbours', () => {
    const a = 'V';
    const b = 'l';
    const k = keyBetween(a, b);
    expect(k > a && k < b).toBe(true);
  });

  it('appends and prepends in order', () => {
    let last = keyBetween(null, null);
    for (let i = 0; i < 200; i++) {
      const next = keyBetween(last, null);
      expect(next > last).toBe(true);
      last = next;
    }
    let first = keyBetween(null, null);
    for (let i = 0; i < 200; i++) {
      const prev = keyBetween(null, first);
      expect(prev < first).toBe(true);
      first = prev;
    }
  });

  it('never produces keys ending in 0 and stays ordered under 2000 random insertions', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const list: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const idx = Math.floor(rnd() * (list.length + 1));
      const k = keyBetween(list[idx - 1] ?? null, list[idx] ?? null);
      expect(k.endsWith('0')).toBe(false);
      list.splice(idx, 0, k);
    }
    const sorted = [...list].sort();
    expect(list).toEqual(sorted);
    expect(new Set(list).size).toBe(list.length);
  });

  it('keysBetween returns ascending keys inside the range', () => {
    const ks = keysBetween('V', 'W', 5);
    expect(ks).toHaveLength(5);
    expect([...ks].sort()).toEqual(ks);
    expect(ks[0]! > 'V' && ks[4]! < 'W').toBe(true);
  });

  it('rejects inverted ranges and invalid keys', () => {
    expect(() => keyBetween('b', 'a')).toThrow();
    expect(() => keyBetween('a!', null)).toThrow();
  });

  it('compareSiblings breaks position ties by id so every device agrees on the order', () => {
    const x = { position: 'V', id: 'aaa' };
    const y = { position: 'V', id: 'bbb' };
    expect([y, x].sort(compareSiblings)).toEqual([x, y]);
  });
});
