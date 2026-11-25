import { Router } from 'express';
import { z } from 'zod';
import { DateKeySchema, dailyNoteId } from '@dks/shared';
import type { Config } from '../../config';
import { withTx, type Db } from '../../db/pool';
import { asyncHandler, notFound } from '../../http/errors';
import { requireAuth } from '../../http/auth';
import { NODE_SELECT, ensureDailyNote, toWireNodes, type NodeRow } from '../nodes/nodesRepo';

const RangeSchema = z.object({ from: DateKeySchema.optional(), to: DateKeySchema.optional() });

export function notesRoutes(db: Db, config: Config): Router {
  const r = Router();
  r.use(requireAuth(config.jwtSecret));

  /** List pages (optionally by date range) with live bullet counts. */
  r.get('/', asyncHandler(async (req, res) => {
    const { from, to } = RangeSchema.parse(req.query);
    const q = await db.query<{ id: string; note_date: string; node_count: number }>(
      `SELECT d.id, d.note_date, count(n.id) FILTER (WHERE n.deleted_at IS NULL)::int AS node_count
         FROM daily_notes d LEFT JOIN nodes n ON n.daily_note_id = d.id
        WHERE d.workspace_id = $1 AND ($2::date IS NULL OR d.note_date >= $2) AND ($3::date IS NULL OR d.note_date <= $3)
        GROUP BY d.id ORDER BY d.note_date DESC LIMIT 400`,
      [req.auth!.workspaceId, from ?? null, to ?? null],
    );
    res.json({ notes: q.rows.map((n) => ({ id: n.id, date: n.note_date, nodeCount: n.node_count })) });
  }));

  /** Fetch one page with its live bullets (flat list, ordered; clients build the tree from parentId + position). */
  r.get('/:date', asyncHandler(async (req, res) => {
    const date = DateKeySchema.parse(req.params['date']);
    const ws = req.auth!.workspaceId;
    const note = await db.query<{ id: string; note_date: string }>('SELECT id, note_date FROM daily_notes WHERE workspace_id = $1 AND note_date = $2', [ws, date]);
    if (!note.rows[0]) throw notFound(`No page for ${date}`);
    const rows = await db.query<NodeRow>(`${NODE_SELECT} WHERE n.workspace_id = $1 AND n.daily_note_id = $2 AND n.deleted_at IS NULL ORDER BY n.parent_id NULLS FIRST, n.position COLLATE "C", n.id`, [ws, note.rows[0].id]);
    res.json({ note: { id: note.rows[0].id, date: note.rows[0].note_date }, nodes: await toWireNodes(db, rows.rows) });
  }));

  /** Create the page if missing. Idempotent: always returns the same page for the same date. */
  r.put('/:date', asyncHandler(async (req, res) => {
    const date = DateKeySchema.parse(req.params['date']);
    const ws = req.auth!.workspaceId;
    const out = await withTx(db, (tx) => ensureDailyNote(tx, ws, date));
    res.status(out.created ? 201 : 200).json({ note: { id: dailyNoteId(ws, date), date }, created: out.created });
  }));

  return r;
}
