import { describe, expect, it } from 'vitest';
import { keyBetween } from '@dks/shared';
import { planAfter, planAppend, planDrop, planFirstChild, planIndent, planMove, planOutdent, subtreeIds, toOutlineText, visibleRows, type OutlineNode } from '../src/domain/outline';

type N = OutlineNode & { content: string };
let counter = 0;
const mk = (id: string, parentId: string | null, position: string, extra: Partial<N> = {}): N => ({ id, parentId, position, deleted: 0, content: id, ...(counter++, extra) });

// A
//   A1
//   A2
// B
const tree = (): N[] => [mk('A', null, 'V'), mk('A1', 'A', 'V'), mk('A2', 'A', 'W'), mk('B', null, 'X')];
const apply = (nodes: N[], id: string, p: { parentId: string | null; position: string } | null): N[] => (p ? nodes.map((n) => (n.id === id ? { ...n, ...p } : n)) : nodes);
const order = (nodes: N[]) => visibleRows(nodes).map((r) => `${'.'.repeat(r.depth)}${r.node.id}`);

describe('visibleRows', () => {
  it('orders depth-first by position', () => {
    expect(order(tree())).toEqual(['A', '.A1', '.A2', 'B']);
  });
  it('hides children of collapsed bullets and ignores deleted ones and orphans', () => {
    const nodes = tree().map((n) => (n.id === 'A' ? { ...n, collapsed: true } : n));
    expect(order(nodes)).toEqual(['A', 'B']);
    expect(order([...tree(), mk('orphan', 'ghost', 'V'), mk('gone', null, 'Y', { deleted: 1 })])).toEqual(['A', '.A1', '.A2', 'B']);
  });
  it('a collapsed bullet WITHOUT children is not shown as collapsed', () => {
    expect(visibleRows([mk('x', null, 'V', { collapsed: true })])[0]!.collapsed).toBe(false);
  });
});

describe('keyboard planners', () => {
  it('Tab indents under the previous sibling as its last child; the first sibling cannot indent', () => {
    expect(planIndent(tree(), 'A1')).toBeNull();
    const after = apply(tree(), 'A2', planIndent(tree(), 'A2'));
    expect(order(after)).toEqual(['A', '.A1', '..A2', 'B']);
    const b = apply(tree(), 'B', planIndent(tree(), 'B'));
    expect(order(b)).toEqual(['A', '.A1', '.A2', '.B']);
  });
  it('Shift+Tab outdents to just after the parent; roots cannot outdent', () => {
    expect(planOutdent(tree(), 'A')).toBeNull();
    const after = apply(tree(), 'A1', planOutdent(tree(), 'A1'));
    expect(order(after)).toEqual(['A', '.A2', 'A1', 'B']);
  });
  it('Alt+Up/Down swaps with the neighbour and stops at the ends', () => {
    expect(planMove(tree(), 'A1', 'up')).toBeNull();
    expect(planMove(tree(), 'A2', 'down')).toBeNull();
    expect(order(apply(tree(), 'A2', planMove(tree(), 'A2', 'up')))).toEqual(['A', '.A2', '.A1', 'B']);
    expect(order(apply(tree(), 'A', planMove(tree(), 'A', 'down')))).toEqual(['B', 'A', '.A1', '.A2']);
  });
  it('a moved bullet carries its subtree', () => {
    expect(order(apply(tree(), 'A', planMove(tree(), 'A', 'down')))).toContain('.A1');
  });
  it('repeated operations keep a consistent total order (stress)', () => {
    let nodes = tree();
    for (let i = 0; i < 300; i++) {
      const rows = visibleRows(nodes);
      const r = rows[(i * 7) % rows.length]!.node;
      const op = i % 4;
      const p = op === 0 ? planIndent(nodes, r.id) : op === 1 ? planOutdent(nodes, r.id) : op === 2 ? planMove(nodes, r.id, 'up') : planMove(nodes, r.id, 'down');
      nodes = apply(nodes, r.id, p);
      expect(visibleRows(nodes)).toHaveLength(4); // nothing lost, nothing duplicated
    }
  });
});

describe('insertion planners', () => {
  it('planAfter places between the bullet and its next sibling', () => {
    const p = planAfter(tree(), 'A')!;
    expect(order([...tree(), mk('N', p.parentId, p.position)])).toEqual(['A', '.A1', '.A2', 'N', 'B']);
  });
  it('planFirstChild and planAppend', () => {
    const f = planFirstChild(tree(), 'A');
    expect(order([...tree(), mk('N', f.parentId, f.position)])).toEqual(['A', '.N', '.A1', '.A2', 'B']);
    const a = planAppend(tree(), 'A');
    expect(order([...tree(), mk('N', a.parentId, a.position)])).toEqual(['A', '.A1', '.A2', '.N', 'B']);
    expect(planAppend([], null).position).toBe(keyBetween(null, null));
  });
});

describe('drag and drop planning', () => {
  it.each([
    ['before', 'B', ['A', '.A2', 'B'.replace('B', 'A1'), 'B']] as const,
  ])('moves A1 %s B', (zone, target) => {
    const out = order(apply(tree(), 'A1', planDrop(tree(), 'A1', target, zone)));
    expect(out).toEqual(['A', '.A2', 'A1', 'B']);
  });
  it('after / inside', () => {
    expect(order(apply(tree(), 'A1', planDrop(tree(), 'A1', 'B', 'after')))).toEqual(['A', '.A2', 'B', 'A1']);
    expect(order(apply(tree(), 'B', planDrop(tree(), 'B', 'A1', 'inside')))).toEqual(['A', '.A1', '..B', '.A2']);
  });
  it('cannot drop onto itself or into its own subtree', () => {
    expect(planDrop(tree(), 'A', 'A', 'inside')).toBeNull();
    expect(planDrop(tree(), 'A', 'A1', 'inside')).toBeNull();
    expect(planDrop(tree(), 'A', 'A2', 'after')).toBeNull();
  });
});

describe('helpers', () => {
  it('subtreeIds is parent-first and includes descendants only', () => {
    expect(subtreeIds(tree(), 'A')).toEqual(['A', 'A1', 'A2']);
    expect(subtreeIds(tree(), 'B')).toEqual(['B']);
  });
  it('toOutlineText indents children and can be scoped to one bullet', () => {
    expect(toOutlineText(tree())).toBe('- A\n  - A1\n  - A2\n- B');
    expect(toOutlineText(tree(), 'A')).toBe('- A\n  - A1\n  - A2');
    expect(toOutlineText(tree(), 'nope')).toBe('');
  });
});
