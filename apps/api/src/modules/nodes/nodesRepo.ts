import type { NodeType, WireNode } from '@dks/shared';
import { dailyNoteId } from '@dks/shared';
import type { FieldMeta } from '@dks/shared';
import type { Tx, Db } from '../../db/pool';

type Q = Tx | Db;

export interface NodeRow {
  id: string;
  daily_note_id: string;
  note_date: string;
  parent_id: string | null;
  position: string;
  node_type: NodeType;
  content: string;
  done: boolean;
  collapsed: boolean;
  link_target_id: string | null;
  source_ai_output_id: string | null;
  version: number;
  field_meta: Record<string, FieldMeta>;
  updated_by_device: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export const NODE_SELECT = `
  SELECT n.id, n.daily_note_id, d.note_date, n.parent_id, n.position, n.node_type, n.content, n.done, n.collapsed,
         n.link_target_id, n.source_ai_output_id, n.version, n.field_meta, n.updated_by_device,
         n.created_at, n.updated_at, n.deleted_at
    FROM nodes n JOIN daily_notes d ON d.id = n.daily_note_id`;

/** Reserves `n` consecutive change numbers for the workspace and returns the first. Must run inside a write tx: the row lock serialises writers per workspace. */
export async function nextSeq(tx: Tx, workspaceId: string, n = 1): Promise<number> {
  const r = await tx.query<{ change_seq: number }>('UPDATE workspaces SET change_seq = change_seq + $2 WHERE id = $1 RETURNING change_seq', [workspaceId, n]);
  return r.rows[0]!.change_seq - n + 1;
}

/** One page per (workspace, date). The id is derived, so every device and the server agree on it. */
export async function ensureDailyNote(tx: Tx, workspaceId: string, date: string): Promise<{ id: string; created: boolean; version: number }> {
  const found = await tx.query<{ id: string; version: number }>('SELECT id, version FROM daily_notes WHERE workspace_id = $1 AND note_date = $2', [workspaceId, date]);
  if (found.rows[0]) return { id: found.rows[0].id, created: false, version: found.rows[0].version };
  const seq = await nextSeq(tx, workspaceId);
  const id = dailyNoteId(workspaceId, date);
  await tx.query('INSERT INTO daily_notes (id, workspace_id, note_date, version) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id, workspaceId, date, seq]);
  return { id, created: true, version: seq };
}

export async function getNodeRow(tx: Q, workspaceId: string, id: string, opts: { forUpdate?: boolean } = {}): Promise<NodeRow | undefined> {
  const r = await tx.query<NodeRow>(`${NODE_SELECT} WHERE n.workspace_id = $1 AND n.id = $2 ${opts.forUpdate ? 'FOR UPDATE OF n' : ''}`, [workspaceId, id]);
  return r.rows[0];
}

export async function getTagsFor(tx: Q, nodeIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (nodeIds.length === 0) return map;
  const r = await tx.query<{ node_id: string; tags: string[] }>(
    `SELECT nt.node_id, array_agg(t.name ORDER BY lower(t.name)) AS tags
       FROM node_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.node_id = ANY($1::uuid[]) GROUP BY nt.node_id`,
    [nodeIds],
  );
  for (const row of r.rows) map.set(row.node_id, row.tags);
  return map;
}

export function toWireNode(row: NodeRow, tags: string[]): WireNode {
  return {
    id: row.id,
    noteDate: row.note_date,
    parentId: row.parent_id,
    position: row.position,
    nodeType: row.node_type,
    content: row.content,
    done: row.done,
    collapsed: row.collapsed,
    tags,
    linkTargetId: row.link_target_id,
    aiOutputId: row.source_ai_output_id,
    deleted: row.deleted_at !== null,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function toWireNodes(tx: Q, rows: NodeRow[]): Promise<WireNode[]> {
  const tags = await getTagsFor(tx, rows.map((r) => r.id));
  return rows.map((r) => toWireNode(r, tags.get(r.id) ?? []));
}

/** Makes the node's tag set equal to `names` (case-insensitive). New links record their AI provenance when given. */
export async function setNodeTags(tx: Tx, workspaceId: string, nodeId: string, names: string[], aiOutputId: string | null): Promise<void> {
  const seen = new Set<string>();
  const clean = names.map((n) => n.trim()).filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
  const tagIds: string[] = [];
  for (const name of clean) {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO tags (workspace_id, name) VALUES ($1, $2)
       ON CONFLICT (workspace_id, lower(name)) DO UPDATE SET name = tags.name RETURNING id`,
      [workspaceId, name],
    );
    tagIds.push(r.rows[0]!.id);
  }
  await tx.query('DELETE FROM node_tags WHERE node_id = $1 AND tag_id <> ALL($2::uuid[])', [nodeId, tagIds]);
  for (const tagId of tagIds) {
    await tx.query(
      `INSERT INTO node_tags (node_id, tag_id, workspace_id, source, ai_output_id) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (node_id, tag_id) DO NOTHING`,
      [nodeId, tagId, workspaceId, aiOutputId ? 'ai' : 'user', aiOutputId],
    );
  }
}

/** Returns the id if the AI output exists in this workspace, otherwise null (a dangling provenance link is dropped, not an error). */
export async function validAiOutputId(tx: Tx, workspaceId: string, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const r = await tx.query('SELECT 1 FROM ai_outputs WHERE id = $1 AND workspace_id = $2', [id, workspaceId]);
  return r.rowCount ? id : null;
}

export async function markAiOutputApplied(tx: Tx, aiOutputId: string): Promise<void> {
  await tx.query('UPDATE ai_outputs SET applied_at = COALESCE(applied_at, now()) WHERE id = $1', [aiOutputId]);
}

/** True when `candidateParentId` is `nodeId` itself or one of its descendants (moving there would create a cycle). */
export async function wouldCreateCycle(tx: Tx, workspaceId: string, nodeId: string, candidateParentId: string): Promise<boolean> {
  const r = await tx.query(
    `WITH RECURSIVE ancestors AS (
       SELECT id, parent_id FROM nodes WHERE id = $1 AND workspace_id = $3
       UNION ALL
       SELECT n.id, n.parent_id FROM nodes n JOIN ancestors a ON n.id = a.parent_id WHERE n.workspace_id = $3
     ) SELECT 1 FROM ancestors WHERE id = $2 LIMIT 1`,
    [candidateParentId, nodeId, workspaceId],
  );
  return (r.rowCount ?? 0) > 0;
}
