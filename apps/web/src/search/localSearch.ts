import { compareSiblings, type SearchHit, type SearchQuery } from '@dks/shared';
import type { LocalNode } from '../data/localDb';

/** Same semantics as the server query (all terms, case-insensitive substring; date range; type; tag), run on IndexedDB data. */
export function searchLocal(nodes: LocalNode[], q: Partial<SearchQuery>): SearchHit[] {
  const terms = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const tag = q.tag?.toLowerCase();
  return nodes
    .filter((n) => !n.deleted)
    .filter((n) => terms.every((t) => n.content.toLowerCase().includes(t)))
    .filter((n) => (!q.from || n.noteDate >= q.from) && (!q.to || n.noteDate <= q.to))
    .filter((n) => !q.type || n.nodeType === q.type)
    .filter((n) => !tag || n.tags.some((t) => t.toLowerCase() === tag))
    .sort((a, b) => (a.noteDate === b.noteDate ? compareSiblings(a, b) : a.noteDate < b.noteDate ? 1 : -1))
    .slice(0, q.limit ?? 50)
    .map((n) => ({ nodeId: n.id, noteDate: n.noteDate, nodeType: n.nodeType, content: n.content, tags: n.tags, done: n.done }));
}
