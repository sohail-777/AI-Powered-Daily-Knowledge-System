import { compareSiblings, keyBetween, type NodeType } from '@dks/shared';

/**
 * Pure outline logic: no React, no IndexedDB. Everything the keyboard and drag & drop do is planned here
 * as a {parentId, position} placement, so it can be unit-tested and so persistence is one small update per move.
 */
export interface OutlineNode {
  id: string;
  parentId: string | null;
  position: string;
  deleted: 0 | 1;
  collapsed?: boolean;
  nodeType?: NodeType;
}
export interface Placement {
  parentId: string | null;
  position: string;
}
export interface Row<T extends OutlineNode> {
  node: T;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
}

export function childrenMap<T extends OutlineNode>(nodes: T[]): Map<string | null, T[]> {
  const live = nodes.filter((n) => !n.deleted);
  const ids = new Set(live.map((n) => n.id));
  const map = new Map<string | null, T[]>();
  for (const n of live) {
    // a bullet whose parent is missing or deleted is an orphan: not shown (the conflicts panel offers to restore its text)
    if (n.parentId !== null && !ids.has(n.parentId)) continue;
    const list = map.get(n.parentId) ?? [];
    list.push(n);
    map.set(n.parentId, list);
  }
  for (const list of map.values()) list.sort(compareSiblings);
  return map;
}

/** Rows in display order. Children of a collapsed bullet are skipped. */
export function visibleRows<T extends OutlineNode>(nodes: T[]): Row<T>[] {
  const kids = childrenMap(nodes);
  const rows: Row<T>[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const n of kids.get(parent) ?? []) {
      const hasChildren = (kids.get(n.id)?.length ?? 0) > 0;
      const collapsed = !!n.collapsed && hasChildren;
      rows.push({ node: n, depth, hasChildren, collapsed });
      if (!collapsed) walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** Id of `id` and all its live descendants (depth-first, parent first). */
export function subtreeIds<T extends OutlineNode>(nodes: T[], id: string): string[] {
  const kids = childrenMap(nodes);
  const out: string[] = [];
  const walk = (x: string) => {
    out.push(x);
    for (const c of kids.get(x) ?? []) walk(c.id);
  };
  walk(id);
  return out;
}

/**
 * A key between two neighbours. Two devices can legitimately choose the SAME position (siblings are then ordered by id), and
 * no key exists strictly between equal keys. In that rare case the new bullet goes just after them: still a valid, consistent order.
 */
function between(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) return keyBetween(a, null);
  return keyBetween(a, b);
}

const siblingsOf = <T extends OutlineNode>(nodes: T[], parentId: string | null) => childrenMap(nodes).get(parentId) ?? [];

/** Placement for a new bullet appended as the last child of `parentId`. */
export function planAppend<T extends OutlineNode>(nodes: T[], parentId: string | null): Placement {
  const s = siblingsOf(nodes, parentId);
  return { parentId, position: between(s[s.length - 1]?.position ?? null, null) };
}

/** Placement for a new bullet directly after `id` (same parent). */
export function planAfter<T extends OutlineNode>(nodes: T[], id: string): Placement | null {
  const n = nodes.find((x) => x.id === id && !x.deleted);
  if (!n) return null;
  const s = siblingsOf(nodes, n.parentId);
  const i = s.findIndex((x) => x.id === id);
  return { parentId: n.parentId, position: between(n.position, s[i + 1]?.position ?? null) };
}

/** Placement for a new bullet as the FIRST child of `id`. */
export function planFirstChild<T extends OutlineNode>(nodes: T[], id: string): Placement {
  const s = siblingsOf(nodes, id);
  return { parentId: id, position: between(null, s[0]?.position ?? null) };
}

/** Tab: become the last child of the previous sibling. Not possible for the first sibling. */
export function planIndent<T extends OutlineNode>(nodes: T[], id: string): Placement | null {
  const n = nodes.find((x) => x.id === id && !x.deleted);
  if (!n) return null;
  const s = siblingsOf(nodes, n.parentId);
  const i = s.findIndex((x) => x.id === id);
  const prev = s[i - 1];
  return prev ? planAppend(nodes, prev.id) : null;
}

/** Shift+Tab: become the next sibling of the parent. Following siblings stay where they are. */
export function planOutdent<T extends OutlineNode>(nodes: T[], id: string): Placement | null {
  const n = nodes.find((x) => x.id === id && !x.deleted);
  if (!n || n.parentId === null) return null;
  const parent = nodes.find((x) => x.id === n.parentId);
  if (!parent) return null;
  return planAfter(nodes, parent.id);
}

/** Alt+Up / Alt+Down: swap with the neighbouring sibling. */
export function planMove<T extends OutlineNode>(nodes: T[], id: string, dir: 'up' | 'down'): Placement | null {
  const n = nodes.find((x) => x.id === id && !x.deleted);
  if (!n) return null;
  const s = siblingsOf(nodes, n.parentId);
  const i = s.findIndex((x) => x.id === id);
  if (dir === 'up') {
    if (i <= 0) return null;
    return { parentId: n.parentId, position: between(s[i - 2]?.position ?? null, s[i - 1]!.position) };
  }
  if (i < 0 || i >= s.length - 1) return null;
  return { parentId: n.parentId, position: between(s[i + 1]!.position, s[i + 2]?.position ?? null) };
}

export type DropZone = 'before' | 'after' | 'inside';

/** Drag & drop: where does `dragId` land when dropped on `targetId`? null = not allowed (self / own descendant). */
export function planDrop<T extends OutlineNode>(nodes: T[], dragId: string, targetId: string, zone: DropZone): Placement | null {
  if (dragId === targetId) return null;
  if (subtreeIds(nodes, dragId).includes(targetId)) return null;
  const target = nodes.find((x) => x.id === targetId && !x.deleted);
  if (!target) return null;
  // compute against the tree WITHOUT the dragged bullet so its own old position never acts as a neighbour
  const rest = nodes.filter((x) => x.id !== dragId);
  if (zone === 'inside') return planAppend(rest, target.id);
  const s = siblingsOf(rest, target.parentId);
  const i = s.findIndex((x) => x.id === targetId);
  if (zone === 'before') return { parentId: target.parentId, position: between(s[i - 1]?.position ?? null, target.position) };
  return { parentId: target.parentId, position: between(target.position, s[i + 1]?.position ?? null) };
}

/** Indented outline text of the whole day (or of one bullet and its children): the "original" shown beside AI suggestions. */
export function toOutlineText<T extends OutlineNode & { content: string }>(nodes: T[], rootId: string | null = null): string {
  const kids = childrenMap(nodes);
  const lines: string[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const n of kids.get(parent) ?? []) {
      if (n.content.trim()) lines.push(`${'  '.repeat(depth)}- ${n.content.trim()}`);
      walk(n.id, depth + 1);
    }
  };
  if (rootId) {
    const root = nodes.find((n) => n.id === rootId && !n.deleted);
    if (!root) return '';
    if (root.content.trim()) lines.push(`- ${root.content.trim()}`);
    walk(rootId, 1);
  } else walk(null, 0);
  return lines.join('\n');
}
