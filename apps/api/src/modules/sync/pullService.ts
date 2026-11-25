import type { PullResponse, WireConflict } from '@dks/shared';
import { withTx, type Db } from '../../db/pool';
import { NODE_SELECT, toWireNodes, type NodeRow } from '../nodes/nodesRepo';
import { upsertDevice, type SyncAuth } from './pushService';

/**
 * Pull everything that changed after `cursor`.
 * The cursor is the workspace change number. Because writers are serialised per workspace, a reader that has seen
 * change N has seen every change <= N. The page is read from one REPEATABLE READ snapshot so nodes, notes and
 * conflicts are mutually consistent. Tombstones are included so deletes propagate.
 */
export async function pullChanges(db: Db, auth: SyncAuth, q: { deviceId: string; cursor: number; limit: number }): Promise<PullResponse> {
  await upsertDevice(db, auth, q.deviceId);

  const out = await withTx(
    db,
    async (tx) => {
      const head = (await tx.query<{ change_seq: number }>('SELECT change_seq FROM workspaces WHERE id = $1', [auth.workspaceId])).rows[0]!.change_seq;
      const rows = (
        await tx.query<NodeRow>(`${NODE_SELECT} WHERE n.workspace_id = $1 AND n.version > $2 ORDER BY n.version LIMIT $3`, [auth.workspaceId, q.cursor, q.limit + 1])
      ).rows;
      const hasMore = rows.length > q.limit;
      const page = hasMore ? rows.slice(0, q.limit) : rows;
      const upTo = hasMore ? page[page.length - 1]!.version : Math.max(head, q.cursor);

      const notes = (
        await tx.query<{ id: string; note_date: string; version: number }>(
          'SELECT id, note_date, version FROM daily_notes WHERE workspace_id = $1 AND version > $2 AND version <= $3 ORDER BY version',
          [auth.workspaceId, q.cursor, upTo],
        )
      ).rows.map((n) => ({ id: n.id, date: n.note_date, version: n.version }));

      const conflicts = (
        await tx.query<{ id: string; kind: WireConflict['kind']; node_id: string; note_date: string | null; field: string | null; loser_value: unknown; current_value: unknown; created_at: Date }>(
          `SELECT id, kind, node_id, note_date, field, loser_value, current_value, created_at FROM sync_conflicts
            WHERE workspace_id = $1 AND loser_device_id = $2 AND change_seq > $3 AND change_seq <= $4 ORDER BY change_seq`,
          [auth.workspaceId, q.deviceId, q.cursor, upTo],
        )
      ).rows.map<WireConflict>((c) => ({
        id: c.id, kind: c.kind, nodeId: c.node_id, noteDate: c.note_date, field: c.field,
        yourValue: c.loser_value, currentValue: c.current_value, createdAt: c.created_at.toISOString(),
      }));

      return { nodes: await toWireNodes(tx, page), notes, conflicts, cursor: upTo, hasMore } satisfies PullResponse;
    },
    { readOnlySnapshot: true },
  );

  await db.query('UPDATE devices SET last_pull_cursor = GREATEST(last_pull_cursor, $2), last_pull_at = now() WHERE id = $1', [q.deviceId, out.cursor]);
  return out;
}
