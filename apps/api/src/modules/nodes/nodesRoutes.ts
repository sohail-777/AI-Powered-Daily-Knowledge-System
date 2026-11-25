import { Router } from 'express';
import { z } from 'zod';
import {
  ContentSchema, DateKeySchema, NodePatchSchema, NodeTypeSchema, PositionSchema, TagsSchema, UuidSchema, derivedId, keyBetween, newId,
  type SyncOp, type WireNode,
} from '@dks/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/pool';
import { HttpError, asyncHandler, notFound } from '../../http/errors';
import { requireAuth } from '../../http/auth';
import { pushOps } from '../sync/pushService';
import { NODE_SELECT, getNodeRow, toWireNodes } from './nodesRepo';

const CreateBody = z.object({
  id: UuidSchema.optional(),
  noteDate: DateKeySchema,
  parentId: UuidSchema.nullable().default(null),
  position: PositionSchema.optional(),
  nodeType: NodeTypeSchema.default('text'),
  content: ContentSchema.default(''),
  done: z.boolean().default(false),
  collapsed: z.boolean().default(false),
  tags: TagsSchema.default([]),
  linkTargetId: UuidSchema.nullable().default(null),
}).strict();

const PatchBody = NodePatchSchema.extend({ baseVersion: z.number().int().nonnegative().optional() }).strict();

/**
 * Plain REST access to nodes. Writes go through the SAME op engine as sync (idempotency, conflict rule, versions),
 * attributed to a per-workspace "rest-api" device, so REST and offline clients can never disagree about the rules.
 */
export function nodesRoutes(db: Db, config: Config): Router {
  const r = Router();
  r.use(requireAuth(config.jwtSecret));
  const deviceFor = (ws: string) => derivedId(ws, 'rest-api-device');

  async function fetchOne(ws: string, id: string): Promise<WireNode | undefined> {
    const row = await getNodeRow(db, ws, id);
    return row ? (await toWireNodes(db, [row]))[0] : undefined;
  }

  r.get('/:id', asyncHandler(async (req, res) => {
    const node = await fetchOne(req.auth!.workspaceId, UuidSchema.parse(req.params['id']));
    if (!node || node.deleted) throw notFound('Node not found');
    res.json({ node });
  }));

  r.post('/', asyncHandler(async (req, res) => {
    const body = CreateBody.parse(req.body);
    const ws = req.auth!.workspaceId;
    let position = body.position;
    if (!position) {
      const last = await db.query<{ position: string }>(
        `SELECT n.position FROM nodes n JOIN daily_notes d ON d.id = n.daily_note_id
          WHERE n.workspace_id = $1 AND d.note_date = $2 AND n.parent_id IS NOT DISTINCT FROM $3 AND n.deleted_at IS NULL
          ORDER BY n.position COLLATE "C" DESC, n.id DESC LIMIT 1`,
        [ws, body.noteDate, body.parentId],
      );
      position = keyBetween(last.rows[0]?.position ?? null, null);
    }
    const id = body.id ?? newId();
    const op: SyncOp = {
      opId: newId(), type: 'node.create', nodeId: id, ts: Date.now(),
      node: { noteDate: body.noteDate, parentId: body.parentId, position, nodeType: body.nodeType, content: body.content, done: body.done, collapsed: body.collapsed, tags: body.tags, linkTargetId: body.linkTargetId, aiOutputId: null },
    };
    const out = await pushOps(db, req.auth!, { deviceId: deviceFor(ws), deviceLabel: 'rest-api', ops: [op] });
    const result = out.results[0]!;
    if (result.status === 'conflict' || result.status === 'rejected') throw new HttpError(409, 'CONFLICT', `Node was not created: ${result.reason}`);
    res.status(result.status === 'applied' ? 201 : 200).json({ node: await fetchOne(ws, id) });
  }));

  r.patch('/:id', asyncHandler(async (req, res) => {
    const id = UuidSchema.parse(req.params['id']);
    const { baseVersion, ...patch } = PatchBody.parse(req.body);
    if (Object.keys(patch).length === 0) throw new HttpError(400, 'BAD_REQUEST', 'Empty patch');
    const ws = req.auth!.workspaceId;
    const current = await getNodeRow(db, ws, id);
    if (!current) throw notFound('Node not found');
    // Without an explicit baseVersion the caller is saying "I am editing what is there now".
    const op: SyncOp = { opId: newId(), type: 'node.update', nodeId: id, ts: Date.now(), baseVersion: baseVersion ?? current.version, patch };
    const out = await pushOps(db, req.auth!, { deviceId: deviceFor(ws), deviceLabel: 'rest-api', ops: [op] });
    const result = out.results[0]!;
    if (result.status === 'rejected') throw new HttpError(409, 'CONFLICT', `Update rejected: ${result.reason}`);
    if (result.status === 'conflict' && !result.version) throw new HttpError(409, 'CONFLICT', `Update not applied: ${result.reason}`);
    res.json({ node: await fetchOne(ws, id), result });
  }));

  r.delete('/:id', asyncHandler(async (req, res) => {
    const id = UuidSchema.parse(req.params['id']);
    const ws = req.auth!.workspaceId;
    const current = await getNodeRow(db, ws, id);
    if (!current) throw notFound('Node not found');
    const op: SyncOp = { opId: newId(), type: 'node.delete', nodeId: id, ts: Date.now(), baseVersion: current.version };
    await pushOps(db, req.auth!, { deviceId: deviceFor(ws), deviceLabel: 'rest-api', ops: [op] });
    res.status(204).end();
  }));

  /** Children of a node (live), ordered. */
  r.get('/:id/children', asyncHandler(async (req, res) => {
    const id = UuidSchema.parse(req.params['id']);
    const rows = await db.query(`${NODE_SELECT} WHERE n.workspace_id = $1 AND n.parent_id = $2 AND n.deleted_at IS NULL ORDER BY n.position COLLATE "C", n.id`, [req.auth!.workspaceId, id]);
    res.json({ nodes: await toWireNodes(db, rows.rows as never) });
  }));
  return r;
}
