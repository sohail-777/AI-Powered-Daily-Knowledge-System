import type { NodeType, SearchHit, SearchQuery } from '@dks/shared';
import type { Db } from '../../db/pool';

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * Keyword search + filters, executed in PostgreSQL.
 *  - keyword: every whitespace-separated term must appear (case-insensitive substring); served by the pg_trgm GIN index
 *  - date range: daily_notes.note_date
 *  - node type: nodes.node_type
 *  - tag: EXISTS over node_tags/tags (case-insensitive)
 *  All filters are optional and combine with AND.
 */
export async function searchNodes(db: Db, workspaceId: string, q: SearchQuery): Promise<SearchHit[]> {
  const where: string[] = ['n.workspace_id = $1', 'n.deleted_at IS NULL'];
  const params: unknown[] = [workspaceId];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  const terms = (q.q ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  for (const t of terms) where.push(`n.content ILIKE ${p(`%${escapeLike(t)}%`)}`);
  if (q.from) where.push(`d.note_date >= ${p(q.from)}::date`);
  if (q.to) where.push(`d.note_date <= ${p(q.to)}::date`);
  if (q.type) where.push(`n.node_type = ${p(q.type)}`);
  if (q.tag) {
    where.push(`EXISTS (SELECT 1 FROM node_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.node_id = n.id AND lower(t.name) = lower(${p(q.tag)}))`);
  }
  const limit = p(q.limit);

  const r = await db.query<{ id: string; note_date: string; node_type: NodeType; content: string; done: boolean; tags: string[] }>(
    `SELECT n.id, d.note_date, n.node_type, n.content, n.done,
            COALESCE((SELECT array_agg(t.name ORDER BY lower(t.name)) FROM node_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.node_id = n.id), '{}') AS tags
       FROM nodes n JOIN daily_notes d ON d.id = n.daily_note_id
      WHERE ${where.join(' AND ')}
      ORDER BY d.note_date DESC, n.position COLLATE "C", n.id
      LIMIT ${limit}`,
    params,
  );
  return r.rows.map((x) => ({ nodeId: x.id, noteDate: x.note_date, nodeType: x.node_type, content: x.content, tags: x.tags, done: x.done }));
}
