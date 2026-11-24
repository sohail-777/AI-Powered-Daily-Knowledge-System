/**
 * Conflict rule for concurrent edits (documented in docs/sync-and-conflicts.md).
 *
 * Every mutable field of a node is an independent register: content, nodeType, done, collapsed, tags,
 * linkTargetId and "placement" (parentId + position, always changed together).
 * The server stores for each field { ts, dev, ver }: the client timestamp, device id and the server version at
 * which the value was last written.
 *
 * An incoming op carries `baseVersion` = the node version its device last pulled.
 *   1. Same device wrote the stored value, or the op was made after seeing it (baseVersion >= stored.ver)
 *      -> causally later. APPLY. No conflict.
 *   2. Otherwise the edits are concurrent. Identical values converge silently.
 *   3. Different values: last-writer-wins by (ts, deviceId). The loser's value is NOT dropped silently: it is
 *      recorded in sync_conflicts and delivered to the loser's device, which offers "Restore as new bullet".
 */
export interface FieldMeta {
  ts: number;
  dev: string;
  ver: number;
}

export interface FieldDecision {
  apply: boolean;
  /** Present only for a true concurrent edit with different values. */
  conflict: null | { loser: 'incoming' | 'stored' };
}

export function decideField(args: {
  baseVersion: number;
  stored: FieldMeta | undefined;
  incoming: { ts: number; dev: string };
  sameValue: boolean;
}): FieldDecision {
  const { baseVersion, stored, incoming, sameValue } = args;
  if (!stored) return { apply: true, conflict: null };
  if (stored.dev === incoming.dev || baseVersion >= stored.ver) return { apply: true, conflict: null };
  if (sameValue) return { apply: false, conflict: null };
  const incomingWins = incoming.ts > stored.ts || (incoming.ts === stored.ts && incoming.dev > stored.dev);
  return { apply: incomingWins, conflict: { loser: incomingWins ? 'stored' : 'incoming' } };
}

export const CONFLICT_KINDS = [
  'edit_edit', // concurrent edit of the same field, different values (loser value preserved)
  'edit_deleted', // edit arrived for a node already deleted elsewhere (delete wins)
  'deleted_after_edit', // node was deleted by a device that had not seen your newer edit (delete wins)
  'parent_deleted', // new/moved bullet whose parent was deleted elsewhere
  'cycle_prevented', // concurrent moves would create a cycle; the move was not applied
] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

/** Hybrid timestamp: never goes backwards on a device, and moves ahead of any timestamp it has seen. */
export function nextTimestamp(last: number, now: number = Date.now()): number {
  return Math.max(now, last + 1);
}
