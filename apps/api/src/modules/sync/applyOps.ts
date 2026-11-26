import { decideField, type ConflictKind, type FieldMeta, type OpResult, type SyncOp, type NodePatch } from '@dks/shared';
import type { Tx } from '../../db/pool';
import {
  ensureDailyNote, getNodeRow, getTagsFor, markAiOutputApplied, nextSeq, setNodeTags, validAiOutputId, wouldCreateCycle,
} from '../nodes/nodesRepo';

export interface ApplyContext {
  tx: Tx;
  workspaceId: string;
  deviceId: string;
}

export type Outcome = Omit<OpResult, 'opId'>;

interface ConflictInput {
  nodeId: string;
  noteDate: string | null;
  kind: ConflictKind;
  field: string | null;
  loserDeviceId: string;
  loserValue: unknown;
  currentValue: unknown;
  opId: string;
}

async function recordConflict(ctx: ApplyContext, c: ConflictInput): Promise<void> {
  const seq = await nextSeq(ctx.tx, ctx.workspaceId);
  await ctx.tx.query(
    `INSERT INTO sync_conflicts (workspace_id, node_id, note_date, kind, field, loser_device_id, loser_value, current_value, op_id, change_seq)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [ctx.workspaceId, c.nodeId, c.noteDate, c.kind, c.field, c.loserDeviceId, JSON.stringify(c.loserValue ?? null), JSON.stringify(c.currentValue ?? null), c.opId, seq],
  );
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameTags = (a: string[], b: string[]) => sameJson([...a].map((x) => x.toLowerCase()).sort(), [...b].map((x) => x.toLowerCase()).sort());

/** Applies one op inside the caller's transaction/savepoint. Pure data-layer logic; the HTTP layer never sees it. */
export async function applyOp(ctx: ApplyContext, op: SyncOp): Promise<Outcome> {
  switch (op.type) {
    case 'note.ensure': {
      const n = await ensureDailyNote(ctx.tx, ctx.workspaceId, op.date);
      return n.created ? { status: 'applied', version: n.version } : { status: 'noop', reason: 'already_exists' };
    }
    case 'node.create':
      return applyCreate(ctx, op);
    case 'node.update':
      return applyUpdate(ctx, op);
    case 'node.delete':
      return applyDelete(ctx, op);
  }
}

/* --------------------------------------------------------------------------------------- create */
async function applyCreate(ctx: ApplyContext, op: Extract<SyncOp, { type: 'node.create' }>): Promise<Outcome> {
  const { tx, workspaceId: ws, deviceId } = ctx;
  const n = op.node;

  const existing = await tx.query<{ workspace_id: string }>('SELECT workspace_id FROM nodes WHERE id = $1', [op.nodeId]);
  if (existing.rows[0]) {
    return existing.rows[0].workspace_id === ws ? { status: 'noop', reason: 'already_exists' } : { status: 'rejected', reason: 'id_taken' };
  }

  if (n.parentId) {
    const parent = await getNodeRow(tx, ws, n.parentId);
    if (!parent || parent.deleted_at) {
      await recordConflict(ctx, { nodeId: op.nodeId, noteDate: n.noteDate, kind: 'parent_deleted', field: 'content', loserDeviceId: deviceId, loserValue: { content: n.content, nodeType: n.nodeType }, currentValue: null, opId: op.opId });
      return { status: 'conflict', reason: 'parent_deleted' };
    }
    if (parent.note_date !== n.noteDate) return { status: 'rejected', reason: 'parent_on_other_page' };
  }

  const aiOutputId = await validAiOutputId(tx, ws, n.aiOutputId);
  let linkTarget: string | null = null;
  if (n.linkTargetId) {
    const t = await tx.query('SELECT 1 FROM nodes WHERE id = $1 AND workspace_id = $2', [n.linkTargetId, ws]);
    linkTarget = t.rowCount ? n.linkTargetId : null;
  }

  const note = await ensureDailyNote(tx, ws, n.noteDate);
  const seq = await nextSeq(tx, ws);
  const m: FieldMeta = { ts: op.ts, dev: deviceId, ver: seq };
  const meta = { content: m, nodeType: m, done: m, collapsed: m, tags: m, linkTargetId: m, placement: m };

  await tx.query(
    `INSERT INTO nodes (id, workspace_id, daily_note_id, parent_id, node_type, content, position, done, collapsed,
                        link_target_id, source_ai_output_id, version, field_meta, updated_by_device)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [op.nodeId, ws, note.id, n.parentId, n.nodeType, n.content, n.position, n.done, n.collapsed, linkTarget, aiOutputId, seq, JSON.stringify(meta), deviceId],
  );
  if (n.tags.length) await setNodeTags(tx, ws, op.nodeId, n.tags, null);
  if (aiOutputId) await markAiOutputApplied(tx, aiOutputId);
  return { status: 'applied', version: seq };
}

/* --------------------------------------------------------------------------------------- update */
async function applyUpdate(ctx: ApplyContext, op: Extract<SyncOp, { type: 'node.update' }>): Promise<Outcome> {
  const { tx, workspaceId: ws, deviceId } = ctx;
  const row = await getNodeRow(tx, ws, op.nodeId, { forUpdate: true });
  if (!row) return { status: 'rejected', reason: 'node_not_found' };

  const patch: NodePatch = op.patch;

  // edit vs delete: the delete wins; the edit is reported back so the user can restore their text
  if (row.deleted_at) {
    await recordConflict(ctx, { nodeId: row.id, noteDate: row.note_date, kind: 'edit_deleted', field: Object.keys(patch).join(','), loserDeviceId: deviceId, loserValue: patch, currentValue: null, opId: op.opId });
    return { status: 'conflict', reason: 'node_deleted' };
  }

  const currentTags = (await getTagsFor(tx, [row.id])).get(row.id) ?? [];
  const meta: Record<string, FieldMeta> = { ...row.field_meta };
  const incoming = { ts: op.ts, dev: deviceId };
  const sets: Array<[string, unknown]> = [];
  const conflicts: ConflictInput[] = [];
  let tagsToSet: string[] | undefined;
  let applied = false;

  /** Returns true if the incoming value should be written for `field`. Records the conflict when the edits were concurrent. */
  const consider = (field: string, current: unknown, next: unknown, equal: boolean, label = field): boolean => {
    if (equal) return false;
    const d = decideField({ baseVersion: op.baseVersion, stored: meta[field], incoming, sameValue: false });
    if (d.conflict) {
      const loserIsIncoming = d.conflict.loser === 'incoming';
      conflicts.push({
        nodeId: row.id, noteDate: row.note_date, kind: 'edit_edit', field: label, opId: op.opId,
        loserDeviceId: loserIsIncoming ? deviceId : meta[field]!.dev,
        loserValue: loserIsIncoming ? next : current,
        currentValue: loserIsIncoming ? current : next,
      });
    }
    return d.apply;
  };

  if (patch.content !== undefined && consider('content', row.content, patch.content, patch.content === row.content)) sets.push(['content', patch.content]);
  if (patch.nodeType !== undefined && consider('nodeType', row.node_type, patch.nodeType, patch.nodeType === row.node_type)) sets.push(['node_type', patch.nodeType]);
  if (patch.done !== undefined && consider('done', row.done, patch.done, patch.done === row.done)) sets.push(['done', patch.done]);
  if (patch.collapsed !== undefined && consider('collapsed', row.collapsed, patch.collapsed, patch.collapsed === row.collapsed)) sets.push(['collapsed', patch.collapsed]);
  if (patch.tags !== undefined && consider('tags', currentTags, patch.tags, sameTags(patch.tags, currentTags))) tagsToSet = patch.tags;

  if (patch.linkTargetId !== undefined && consider('linkTargetId', row.link_target_id, patch.linkTargetId, patch.linkTargetId === row.link_target_id)) {
    let target = patch.linkTargetId;
    if (target) {
      const t = await tx.query('SELECT 1 FROM nodes WHERE id = $1 AND workspace_id = $2', [target, ws]);
      if (!t.rowCount) target = null;
    }
    sets.push(['link_target_id', target]);
  }

  if (patch.placement !== undefined) {
    const p = patch.placement;
    const same = p.parentId === row.parent_id && p.position === row.position;
    const before = conflicts.length;
    if (consider('placement', { parentId: row.parent_id, position: row.position }, p, same)) {
      let blocked: ConflictKind | null = null;
      if (p.parentId) {
        const parent = await getNodeRow(tx, ws, p.parentId);
        if (!parent || parent.deleted_at) blocked = 'parent_deleted';
        else if (parent.note_date !== row.note_date) {
          return { status: 'rejected', reason: 'parent_on_other_page' };
        } else if (await wouldCreateCycle(tx, ws, row.id, p.parentId)) blocked = 'cycle_prevented';
      }
      if (blocked) {
        conflicts.length = before; // the move is not applied, so it cannot be a "winning" edit for another device
        conflicts.push({ nodeId: row.id, noteDate: row.note_date, kind: blocked, field: 'placement', loserDeviceId: deviceId, loserValue: p, currentValue: { parentId: row.parent_id, position: row.position }, opId: op.opId });
      } else {
        sets.push(['parent_id', p.parentId], ['position', p.position]);
      }
    }
  }

  const changedFields = new Set<string>();
  for (const [col] of sets) changedFields.add(col === 'parent_id' || col === 'position' ? 'placement' : col === 'node_type' ? 'nodeType' : col === 'link_target_id' ? 'linkTargetId' : col);
  if (tagsToSet !== undefined) changedFields.add('tags');

  let version: number | undefined;
  if (changedFields.size > 0) {
    applied = true;
    version = await nextSeq(tx, ws);
    for (const f of changedFields) meta[f] = { ts: op.ts, dev: deviceId, ver: version };
    const cols = sets.map(([c], i) => `${c} = $${i + 3}`);
    const params = sets.map(([, v]) => v);
    const metaIdx = sets.length + 3;
    await tx.query(
      `UPDATE nodes SET ${cols.length ? cols.join(', ') + ',' : ''} version = $${metaIdx + 1}, field_meta = $${metaIdx}, updated_at = now(), updated_by_device = $${metaIdx + 2}
        WHERE id = $1 AND workspace_id = $2`,
      [row.id, ws, ...params, JSON.stringify(meta), version, deviceId],
    );
    if (tagsToSet !== undefined) {
      const aiId = await validAiOutputId(tx, ws, patch.tagsAiOutputId ?? null);
      await setNodeTags(tx, ws, row.id, tagsToSet, aiId);
      if (aiId) await markAiOutputApplied(tx, aiId);
    }
  }

  // If this device's own change was dropped (lost the conflict, or a move was blocked), its local copy now differs from the
  // server's. Give the node a fresh version so it is delivered again on the very next pull and the device converges.
  if (conflicts.some((c) => c.loserDeviceId === deviceId) && changedFields.size === 0) {
    version = await nextSeq(tx, ws);
    await tx.query('UPDATE nodes SET version = $3 WHERE id = $1 AND workspace_id = $2', [row.id, ws, version]);
  }

  for (const c of conflicts) await recordConflict(ctx, c);
  if (conflicts.length) return { status: 'conflict', ...(version !== undefined ? { version } : {}), reason: conflicts[0]!.kind };
  return applied ? { status: 'applied', version } : { status: 'noop', reason: 'no_change' };
}

/* --------------------------------------------------------------------------------------- delete */
async function applyDelete(ctx: ApplyContext, op: Extract<SyncOp, { type: 'node.delete' }>): Promise<Outcome> {
  const { tx, workspaceId: ws, deviceId } = ctx;
  const row = await getNodeRow(tx, ws, op.nodeId, { forUpdate: true });
  if (!row || row.deleted_at) return { status: 'noop', reason: row ? 'already_deleted' : 'node_not_found' };

  // Delete wins. If someone else changed the node after this device last saw it, tell them what was removed.
  const editedElsewhere = op.baseVersion < row.version && row.updated_by_device && row.updated_by_device !== deviceId;

  // Children are deleted with their parent (documented assumption): tombstone the whole live subtree.
  const sub = await tx.query<{ id: string }>(
    `WITH RECURSIVE subtree AS (
       SELECT id, 0 AS depth FROM nodes WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL
       UNION ALL
       SELECT c.id, s.depth + 1 FROM nodes c JOIN subtree s ON c.parent_id = s.id WHERE c.workspace_id = $2 AND c.deleted_at IS NULL
     ) SELECT id FROM subtree ORDER BY depth, id`,
    [row.id, ws],
  );
  const ids = sub.rows.map((r) => r.id);
  // every tombstone gets its own change number so pull pages never split rows that share a version
  const first = await nextSeq(tx, ws, ids.length);
  const versions = ids.map((_, i) => first + i);
  await tx.query(
    `UPDATE nodes SET deleted_at = now(), updated_at = now(), updated_by_device = $3, version = t.v
       FROM unnest($1::uuid[], $2::bigint[]) AS t(id, v) WHERE nodes.id = t.id`,
    [ids, versions, deviceId],
  );

  if (editedElsewhere) {
    await recordConflict(ctx, { nodeId: row.id, noteDate: row.note_date, kind: 'deleted_after_edit', field: 'content', loserDeviceId: row.updated_by_device!, loserValue: { content: row.content, nodeType: row.node_type }, currentValue: null, opId: op.opId });
  }
  // The deleter's own op succeeded; the conflict row above is delivered to the OTHER device (the editor).
  return { status: 'applied', version: versions[versions.length - 1] };
}
