import Dexie, { type DexieOptions, type Table } from 'dexie';
import type { ConflictKind, NodeType, SyncOp } from '@dks/shared';

/** A bullet as stored on this device. `deleted` is 0/1 (not boolean) because IndexedDB cannot index booleans. */
export interface LocalNode {
  id: string;
  noteDate: string;
  parentId: string | null;
  position: string;
  nodeType: NodeType;
  content: string;
  done: boolean;
  collapsed: boolean;
  tags: string[];
  linkTargetId: string | null;
  aiOutputId: string | null;
  deleted: 0 | 1;
  /** Server version this device last pulled for the node (0 = never synced). Sent as baseVersion. */
  serverVersion: number;
  createdAt: number;
  updatedAt: number;
}

export interface LocalNote {
  date: string;
  id: string;
  serverVersion: number;
  createdAt: number;
}

export interface OutboxRow {
  seq?: number;
  opId: string;
  nodeId: string | null;
  op: SyncOp;
  status: 'pending' | 'sending';
  attempts: number;
  createdAt: number;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

export interface LocalConflict {
  id: string;
  kind: ConflictKind | 'rejected';
  nodeId: string;
  noteDate: string | null;
  field: string | null;
  yourValue: unknown;
  currentValue: unknown;
  createdAt: number;
  dismissed: 0 | 1;
}

/**
 * IndexedDB schema (Dexie). The store is the source of truth for the UI; the network is only ever a background sync.
 *   nodes     : every bullet, live and tombstoned, indexed by page, type, tag
 *   notes     : daily pages known on this device
 *   outbox    : ordered queue of pending sync operations (survives refresh and restart)
 *   meta      : deviceId, workspaceId, pull cursor, last timestamp
 *   conflicts : outcomes the user should see (restore / dismiss)
 */
export class LocalDb extends Dexie {
  nodes!: Table<LocalNode, string>;
  notes!: Table<LocalNote, string>;
  outbox!: Table<OutboxRow, number>;
  meta!: Table<MetaRow, string>;
  conflicts!: Table<LocalConflict, string>;

  constructor(name = 'dks-local', options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      nodes: 'id, noteDate, [noteDate+deleted], deleted, parentId, nodeType, *tags, linkTargetId',
      notes: 'date',
      outbox: '++seq, opId, nodeId, status',
      meta: 'key',
      conflicts: 'id, dismissed',
    });
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.meta.get(key))?.value as T | undefined;
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    await this.meta.put({ key, value });
  }

  /** Wipe all user data (used on sign-out / account switch). */
  async wipe(): Promise<void> {
    await this.transaction('rw', [this.nodes, this.notes, this.outbox, this.meta, this.conflicts], async () => {
      await Promise.all([this.nodes.clear(), this.notes.clear(), this.outbox.clear(), this.meta.clear(), this.conflicts.clear()]);
    });
  }
}
