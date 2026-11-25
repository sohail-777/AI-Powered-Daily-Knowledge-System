import type { OpResult, PushRequest, PushResponse } from '@dks/shared';
import { HttpError } from '../../http/errors';
import { withTx, type Db, type Tx } from '../../db/pool';
import { applyOp, type Outcome } from './applyOps';

export interface SyncAuth {
  userId: string;
  workspaceId: string;
}

/** Register or touch a device. A device id that belongs to another account is refused. */
export async function upsertDevice(tx: Tx | Db, auth: SyncAuth, deviceId: string, label?: string): Promise<void> {
  const r = await tx.query(
    `INSERT INTO devices (id, workspace_id, user_id, label) VALUES ($1, $2, $3, COALESCE($4, 'browser'))
     ON CONFLICT (id) DO UPDATE SET last_seen_at = now(), label = COALESCE($4, devices.label)
       WHERE devices.workspace_id = EXCLUDED.workspace_id
     RETURNING id`,
    [deviceId, auth.workspaceId, auth.userId, label ?? null],
  );
  if (!r.rowCount) throw new HttpError(409, 'DEVICE_CONFLICT', 'This device id is registered to another account');
}

/** SQLSTATE classes 22 (data exception) and 23 (integrity violation) are caused by the op itself and will never succeed on retry. */
const isPermanentDbError = (e: unknown) => typeof e === 'object' && e !== null && 'code' in e && /^2[23]/.test(String((e as { code: unknown }).code));

/**
 * Idempotent, ordered, atomic-per-request push.
 *  - The whole request runs in one transaction holding the workspace row lock, so change numbers are assigned in commit order.
 *  - Each op is recorded in sync_operations under its client-generated id. Seeing the same id again returns the stored outcome
 *    and applies nothing (retry after a lost response, double click, two tabs).
 *  - A savepoint per op: a permanently invalid op is recorded as `rejected` and does not block the ops behind it.
 */
export async function pushOps(db: Db, auth: SyncAuth, req: PushRequest): Promise<PushResponse> {
  return withTx(db, async (tx) => {
    await tx.query('SELECT id FROM workspaces WHERE id = $1 FOR UPDATE', [auth.workspaceId]);
    await upsertDevice(tx, auth, req.deviceId, req.deviceLabel);

    const results: OpResult[] = [];
    for (const op of req.ops) {
      const prior = await tx.query<{ workspace_id: string; status: string; change_seq: number | null }>(
        'SELECT workspace_id, status, change_seq FROM sync_operations WHERE op_id = $1',
        [op.opId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].workspace_id !== auth.workspaceId) results.push({ opId: op.opId, status: 'rejected', reason: 'op_id_reused' });
        else results.push({ opId: op.opId, status: 'duplicate', reason: prior.rows[0].status, ...(prior.rows[0].change_seq ? { version: prior.rows[0].change_seq } : {}) });
        continue;
      }

      await tx.query('SAVEPOINT op');
      let outcome: Outcome;
      try {
        outcome = await applyOp({ tx, workspaceId: auth.workspaceId, deviceId: req.deviceId }, op);
        await tx.query('RELEASE SAVEPOINT op');
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT op');
        if (!isPermanentDbError(err)) throw err;
        outcome = { status: 'rejected', reason: 'invalid_operation' };
      }

      const entityId = op.type === 'note.ensure' ? null : op.nodeId;
      await tx.query(
        `INSERT INTO sync_operations (op_id, workspace_id, device_id, op_type, entity_id, payload, client_ts, base_version, status, result, change_seq)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [op.opId, auth.workspaceId, req.deviceId, op.type, entityId, JSON.stringify(op), op.ts, 'baseVersion' in op ? op.baseVersion : 0,
         outcome.status, JSON.stringify({ reason: outcome.reason ?? null }), outcome.version ?? null],
      );
      results.push({ opId: op.opId, ...outcome });
    }

    await tx.query('UPDATE devices SET last_push_at = now() WHERE id = $1', [req.deviceId]);
    const head = await tx.query<{ change_seq: number }>('SELECT change_seq FROM workspaces WHERE id = $1', [auth.workspaceId]);
    return { results, serverCursor: head.rows[0]!.change_seq };
  });
}
