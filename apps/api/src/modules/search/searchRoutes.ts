import { Router } from 'express';
import { SearchQuerySchema } from '@dks/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/pool';
import { asyncHandler } from '../../http/errors';
import { requireAuth } from '../../http/auth';
import { searchNodes } from './searchRepo';

export function searchRoutes(db: Db, config: Config): Router {
  const r = Router();
  const auth = requireAuth(config.jwtSecret); // per route: this router is mounted at /api and must not capture unknown paths

  r.get('/search', auth, asyncHandler(async (req, res) => {
    const q = SearchQuerySchema.parse(req.query);
    res.json({ hits: await searchNodes(db, req.auth!.workspaceId, q) });
  }));

  /** Reference data for filters: node types and the workspace's tags with usage counts. */
  r.get('/node-types', auth, asyncHandler(async (_req, res) => {
    const t = await db.query('SELECT code, label, icon FROM node_types ORDER BY sort_order');
    res.json({ nodeTypes: t.rows });
  }));

  r.get('/tags', auth, asyncHandler(async (req, res) => {
    const t = await db.query<{ name: string; is_category: boolean; uses: number }>(
      `SELECT t.name, t.is_category, count(n.id)::int AS uses
         FROM tags t LEFT JOIN node_tags nt ON nt.tag_id = t.id LEFT JOIN nodes n ON n.id = nt.node_id AND n.deleted_at IS NULL
        WHERE t.workspace_id = $1 GROUP BY t.id ORDER BY t.is_category DESC, lower(t.name)`,
      [req.auth!.workspaceId],
    );
    res.json({ tags: t.rows.map((x) => ({ name: x.name, isCategory: x.is_category, uses: x.uses })) });
  }));
  return r;
}
