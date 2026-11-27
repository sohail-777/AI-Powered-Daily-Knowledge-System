import {
  dailyNoteId, keysBetween, newId, nextTimestamp, type NodePatch, type NodeType, type PullResponse, type SyncOp, type WireConflict,
} from '@dks/shared';
import type { LocalConflict, LocalDb, LocalNode, LocalNote, OutboxRow } from './localDb';
import { childrenMap, planAfter, planAppend, planFirstChild, planIndent, planMove, planOutdent, subtreeIds, visibleRows, type Placement } from '../domain/outline';

export interface NewNodeInput {
  noteDate: string;
  parentId?: string | null;
  placement?: Placement;
  nodeType?: NodeType;
  content?: string;
  done?: boolean;
  tags?: string[];
  linkTargetId?: string | null;
  aiOutputId?: string | null;
  id?: string;
}

type NodeChange = Partial<Pick<LocalNode, 'content' | 'nodeType' | 'done' | 'collapsed' | 'tags' | 'linkTargetId'>> & {
  placement?: Placement;
  tagsAiOutputId?: string | null;
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

function patchLocal(n: LocalNode, p: NodePatch): LocalNode {
  const next = { ...n };
  if (p.content !== undefined) next.content = p.content;
  if (p.nodeType !== undefined) next.nodeType = p.nodeType;
  if (p.done !== undefined) next.done = p.done;
  if (p.collapsed !== undefined) next.collapsed = p.collapsed;
  if (p.tags !== undefined) next.tags = p.tags;
  if (p.linkTargetId !== undefined) next.linkTargetId = p.linkTargetId;
  if (p.placement) {
    next.parentId = p.placement.parentId;
    next.position = p.placement.position;
  }
  return next;
}

/**
 * Local-first repository. EVERY user action is written to IndexedDB first, in one transaction together with its
 * sync operation (outbox row). Nothing here touches the network, so editing never waits on connectivity.
 */
export class LocalStore {
  private lastTs = 0;

  constructor(readonly db: LocalDb, private readonly now: () => number = () => Date.now()) {}

  /* ------------------------------------------------------------------ identity */
  async deviceId(): Promise<string> {
    let id = await this.db.getMeta<string>('deviceId');
    if (!id) {
      id = newId();
      await this.db.setMeta('deviceId', id);
    }
    return id;
  }
  workspaceId() {
    return this.db.getMeta<string>('workspaceId');
  }
  setWorkspace(id: string) {
    return this.db.setMeta('workspaceId', id);
  }
  async cursor(): Promise<number> {
    return (await this.db.getMeta<number>('cursor')) ?? 0;
  }
  private tick(): number {
    this.lastTs = nextTimestamp(this.lastTs, this.now());
    return this.lastTs;
  }

  /* ------------------------------------------------------------------ queries */
  dayNodes(date: string): Promise<LocalNode[]> {
    return this.db.nodes.where('[noteDate+deleted]').equals([date, 0]).toArray();
  }
  getNode(id: string) {
    return this.db.nodes.get(id);
  }
  async liveNodes(): Promise<LocalNode[]> {
    return this.db.nodes.where('deleted').equals(0).toArray();
  }
  async datesWithContent(): Promise<Set<string>> {
    const s = new Set<string>();
    await this.db.nodes.where('deleted').equals(0).each((n) => s.add(n.noteDate));
    return s;
  }
  pendingCount() {
    return this.db.outbox.count();
  }

  /* ------------------------------------------------------------------ outbox plumbing */
  private async addOp(op: SyncOp): Promise<void> {
    await this.db.outbox.add({ opId: op.opId, nodeId: 'nodeId' in op ? op.nodeId : null, op, status: 'pending', attempts: 0, createdAt: this.now() });
  }

  /**
   * Queue an update. Consecutive edits to the same bullet are folded into the op that is still waiting (typing a sentence
   * produces ONE op, not one per keystroke). Folding is skipped when it could reorder an op that references another
   * bullet (move / link) past the creation of that bullet.
   */
  private async queueUpdate(node: LocalNode, patch: NodePatch): Promise<void> {
    const rows = await this.db.outbox.where('nodeId').equals(node.id).toArray();
    const last = rows[rows.length - 1];
    const globalLast = await this.db.outbox.orderBy('seq').last();
    const refsOtherNode = 'placement' in patch || 'linkTargetId' in patch;
    const mergeable = last && last.status === 'pending' && (last.seq === globalLast?.seq || !refsOtherNode);

    if (mergeable && last.op.type === 'node.create' && !('tagsAiOutputId' in patch)) {
      const c = last.op.node;
      if (patch.content !== undefined) c.content = patch.content;
      if (patch.nodeType !== undefined) c.nodeType = patch.nodeType;
      if (patch.done !== undefined) c.done = patch.done;
      if (patch.collapsed !== undefined) c.collapsed = patch.collapsed;
      if (patch.tags !== undefined) c.tags = patch.tags;
      if (patch.linkTargetId !== undefined) c.linkTargetId = patch.linkTargetId;
      if (patch.placement) {
        c.parentId = patch.placement.parentId;
        c.position = patch.placement.position;
      }
      last.op.ts = this.tick();
      await this.db.outbox.put(last);
      return;
    }
    if (mergeable && last.op.type === 'node.update') {
      const clash = patch.tags !== undefined && ('tagsAiOutputId' in last.op.patch || 'tagsAiOutputId' in patch) && last.op.patch.tagsAiOutputId !== patch.tagsAiOutputId;
      if (!clash) {
        last.op.patch = { ...last.op.patch, ...patch };
        last.op.ts = this.tick();
        await this.db.outbox.put(last);
        return;
      }
    }
    await this.addOp({ opId: newId(), type: 'node.update', nodeId: node.id, ts: this.tick(), baseVersion: node.serverVersion, patch });
  }

  /* ------------------------------------------------------------------ pages */
  /** Create the local page record (and, with `announce`, tell the server) if this date has none. */
  async ensureNote(date: string, opts: { announce?: boolean } = {}): Promise<LocalNote> {
    return this.db.transaction('rw', this.db.notes, this.db.outbox, this.db.meta, async () => {
      const existing = await this.db.notes.get(date);
      if (existing) return existing;
      const ws = await this.workspaceId();
      if (!ws) throw new Error('Not signed in');
      const note: LocalNote = { date, id: dailyNoteId(ws, date), serverVersion: 0, createdAt: this.now() };
      await this.db.notes.put(note);
      if (opts.announce) await this.addOp({ opId: newId(), type: 'note.ensure', date, ts: this.tick() });
      return note;
    });
  }

  /* ------------------------------------------------------------------ node commands (all local-first) */
  async createNode(input: NewNodeInput): Promise<LocalNode> {
    return this.db.transaction('rw', this.db.nodes, this.db.notes, this.db.outbox, this.db.meta, async () => {
      await this.ensureNote(input.noteDate);
      const day = await this.dayNodes(input.noteDate);
      const placement = input.placement ?? planAppend(day, input.parentId ?? null);
      const t = this.now();
      const node: LocalNode = {
        id: input.id ?? newId(), noteDate: input.noteDate, parentId: placement.parentId, position: placement.position,
        nodeType: input.nodeType ?? 'text', content: input.content ?? '', done: input.done ?? false, collapsed: false,
        tags: input.tags ?? [], linkTargetId: input.linkTargetId ?? null, aiOutputId: input.aiOutputId ?? null,
        deleted: 0, serverVersion: 0, createdAt: t, updatedAt: t,
      };
      await this.db.nodes.add(node);
      await this.addOp({
        opId: newId(), type: 'node.create', nodeId: node.id, ts: this.tick(),
        node: { noteDate: node.noteDate, parentId: node.parentId, position: node.position, nodeType: node.nodeType, content: node.content, done: node.done, collapsed: node.collapsed, tags: node.tags, linkTargetId: node.linkTargetId, aiOutputId: node.aiOutputId },
      });
      return node;
    });
  }

  /** Several AI-created bullets, appended to the end of the page in order. One transaction. */
  async createMany(noteDate: string, items: Array<Omit<NewNodeInput, 'noteDate' | 'placement' | 'parentId'>>): Promise<LocalNode[]> {
    return this.db.transaction('rw', this.db.nodes, this.db.notes, this.db.outbox, this.db.meta, async () => {
      const roots = childrenMap(await this.dayNodes(noteDate)).get(null) ?? [];
      const keys = keysBetween(roots[roots.length - 1]?.position ?? null, null, items.length);
      const out: LocalNode[] = [];
      for (let i = 0; i < items.length; i++) out.push(await this.createNode({ ...items[i]!, noteDate, placement: { parentId: null, position: keys[i]! } }));
      return out;
    });
  }

  async updateNode(id: string, change: NodeChange): Promise<void> {
    await this.db.transaction('rw', this.db.nodes, this.db.outbox, async () => {
      const n = await this.db.nodes.get(id);
      if (!n || n.deleted) return;
      const patch: NodePatch = {};
      if (change.content !== undefined && change.content !== n.content) patch.content = change.content;
      if (change.nodeType !== undefined && change.nodeType !== n.nodeType) patch.nodeType = change.nodeType;
      if (change.done !== undefined && change.done !== n.done) patch.done = change.done;
      if (change.collapsed !== undefined && change.collapsed !== n.collapsed) patch.collapsed = change.collapsed;
      if (change.tags !== undefined && !sameSet(change.tags, n.tags)) {
        patch.tags = change.tags;
        if (change.tagsAiOutputId) patch.tagsAiOutputId = change.tagsAiOutputId;
      }
      if (change.linkTargetId !== undefined && change.linkTargetId !== n.linkTargetId) patch.linkTargetId = change.linkTargetId;
      if (change.placement && (change.placement.parentId !== n.parentId || change.placement.position !== n.position)) patch.placement = change.placement;
      if (Object.keys(patch).length === 0) return;
      await this.db.nodes.put({ ...patchLocal(n, patch), updatedAt: this.now() });
      await this.queueUpdate(n, patch);
    });
  }

  /**
   * Delete a bullet and, with it, all its children (documented rule). Returns how many bullets were removed.
   *
   * Server convergence: the server cascades a delete to the children IT knows under that bullet, which can differ from this
   * device's view (another device may have just moved a child away). So every bullet that already exists on the server gets its
   * own delete operation (cheap, idempotent): the server then ends in exactly the state this device now shows.
   * A bullet whose creation never left this device simply never existed remotely: its queued operations are cancelled.
   */
  async deleteNode(id: string): Promise<number> {
    return this.db.transaction('rw', this.db.nodes, this.db.outbox, async () => {
      const root = await this.db.nodes.get(id);
      if (!root || root.deleted) return 0;
      const day = await this.dayNodes(root.noteDate);
      const ids = subtreeIds(day, id); // parent first
      const rows = (await this.db.outbox.where('nodeId').anyOf(ids).toArray()) as OutboxRow[];
      const neverSent = new Set(rows.filter((r) => r.op.type === 'node.create' && r.status === 'pending').map((r) => r.nodeId as string));

      const drop = rows.filter((r) => r.status === 'pending' && (neverSent.has(r.nodeId as string) || r.op.type !== 'node.create')).map((r) => r.seq!);
      if (drop.length) await this.db.outbox.bulkDelete(drop);
      for (const nid of ids) {
        const n = await this.db.nodes.get(nid);
        if (n) await this.db.nodes.put({ ...n, deleted: 1, updatedAt: this.now() });
      }
      for (const nid of ids) {
        if (neverSent.has(nid)) continue;
        const n = await this.db.nodes.get(nid);
        await this.addOp({ opId: newId(), type: 'node.delete', nodeId: nid, ts: this.tick(), baseVersion: n?.serverVersion ?? 0 });
      }
      return ids.length;
    });
  }

  /**
   * The server refused to create these bullets (their parent no longer exists there). They never existed remotely, so remove
   * them locally too, otherwise this device would show bullets no other device has. Their text is already kept in the conflicts
   * list ("Restore as new bullet"). Bullets that DO exist on the server are left alone: the server re-delivers them.
   */
  async discardUnsynced(ids: string[]): Promise<void> {
    await this.db.transaction('rw', this.db.nodes, this.db.outbox, async () => {
      for (const id of ids) {
        const n = await this.db.nodes.get(id);
        if (!n || n.deleted) continue;
        const day = await this.dayNodes(n.noteDate);
        for (const nid of subtreeIds(day, id)) {
          const x = await this.db.nodes.get(nid);
          if (!x || (nid !== id && x.serverVersion > 0)) continue;
          await this.db.nodes.put({ ...x, deleted: 1, updatedAt: this.now() });
          const pending = await this.db.outbox.where('nodeId').equals(nid).toArray();
          const drop = pending.filter((r) => r.status === 'pending').map((r) => r.seq!);
          if (drop.length) await this.db.outbox.bulkDelete(drop);
        }
      }
    });
  }

  /** Enter: split the text at the caret. New bullet goes first-child (if the bullet has visible children) or next-sibling. */
  async splitNode(id: string, caret: number): Promise<LocalNode | null> {
    return this.db.transaction('rw', this.db.nodes, this.db.notes, this.db.outbox, this.db.meta, async () => {
      const n = await this.db.nodes.get(id);
      if (!n || n.deleted) return null;
      const day = await this.dayNodes(n.noteDate);
      const row = visibleRows(day).find((r) => r.node.id === id);
      const placement = row?.hasChildren && !row.collapsed ? planFirstChild(day, id) : planAfter(day, id);
      if (!placement) return null;
      const before = n.content.slice(0, caret);
      const after = n.content.slice(caret);
      if (before !== n.content) await this.updateNode(id, { content: before });
      return this.createNode({ noteDate: n.noteDate, placement, content: after, nodeType: n.nodeType === 'task' ? 'task' : 'text' });
    });
  }

  async indent(id: string): Promise<boolean> {
    return this.relocate(id, planIndent, true);
  }
  async outdent(id: string): Promise<boolean> {
    return this.relocate(id, planOutdent, false);
  }
  async move(id: string, dir: 'up' | 'down'): Promise<boolean> {
    return this.relocate(id, (nodes, x) => planMove(nodes, x, dir), false);
  }
  async moveTo(id: string, placement: Placement): Promise<void> {
    const n = await this.db.nodes.get(id);
    if (!n) return;
    await this.updateNode(id, { placement });
    if (placement.parentId) await this.updateNode(placement.parentId, { collapsed: false });
  }
  private async relocate(id: string, plan: (nodes: LocalNode[], id: string) => Placement | null, expandParent: boolean): Promise<boolean> {
    return this.db.transaction('rw', this.db.nodes, this.db.outbox, async () => {
      const n = await this.db.nodes.get(id);
      if (!n || n.deleted) return false;
      const p = plan(await this.dayNodes(n.noteDate), id);
      if (!p) return false;
      await this.updateNode(id, { placement: p });
      if (expandParent && p.parentId) await this.updateNode(p.parentId, { collapsed: false });
      return true;
    });
  }

  async addTags(ids: string[], tags: string[], aiOutputId: string | null = null): Promise<void> {
    for (const id of ids) {
      const n = await this.db.nodes.get(id);
      if (!n) continue;
      const merged = [...n.tags];
      for (const t of tags) if (!merged.some((x) => x.toLowerCase() === t.toLowerCase())) merged.push(t);
      await this.updateNode(id, { tags: merged, ...(aiOutputId ? { tagsAiOutputId: aiOutputId } : {}) });
    }
  }

  /* ------------------------------------------------------------------ sync interface */
  /** Claim the next batch of queued operations (marks them 'sending' so edits made meanwhile never fold into them). */
  async claimBatch(limit: number): Promise<OutboxRow[]> {
    return this.db.transaction('rw', this.db.outbox, async () => {
      const rows = await this.db.outbox.where('status').equals('pending').sortBy('seq');
      const batch = rows.slice(0, limit);
      for (const r of batch) await this.db.outbox.put({ ...r, status: 'sending', attempts: r.attempts + 1 });
      return batch;
    });
  }
  async ackOps(opIds: string[]): Promise<void> {
    await this.db.outbox.where('opId').anyOf(opIds).delete();
  }
  /** Return claimed ops to the queue (network failure / server error) so they are retried with the SAME op ids. */
  async releaseSending(): Promise<void> {
    await this.db.outbox.where('status').equals('sending').modify({ status: 'pending' });
  }

  /** Apply one pulled page atomically with the new cursor. Pending local ops are re-applied on top (rebase). */
  async applyPull(res: PullResponse): Promise<void> {
    await this.db.transaction('rw', this.db.nodes, this.db.notes, this.db.outbox, this.db.meta, this.db.conflicts, async () => {
      for (const w of res.nodes) {
        const local = await this.db.nodes.get(w.id);
        if (local && local.serverVersion >= w.version) continue; // already have this (or newer): idempotent
        let next: LocalNode = {
          id: w.id, noteDate: w.noteDate, parentId: w.parentId, position: w.position, nodeType: w.nodeType, content: w.content,
          done: w.done, collapsed: w.collapsed, tags: w.tags, linkTargetId: w.linkTargetId, aiOutputId: w.aiOutputId,
          deleted: w.deleted ? 1 : 0, serverVersion: w.version, createdAt: local?.createdAt ?? Date.parse(w.createdAt), updatedAt: Date.parse(w.updatedAt),
        };
        if (!w.deleted) {
          for (const r of await this.db.outbox.where('nodeId').equals(w.id).sortBy('seq')) {
            if (r.op.type === 'node.update') next = patchLocal(next, r.op.patch);
            else if (r.op.type === 'node.delete') next.deleted = 1;
          }
        }
        await this.db.nodes.put(next);
      }
      for (const n of res.notes) {
        const ex = await this.db.notes.get(n.date);
        await this.db.notes.put({ date: n.date, id: n.id, serverVersion: n.version, createdAt: ex?.createdAt ?? this.now() });
      }
      for (const c of res.conflicts) await this.putConflictIfNew(c);
      await this.db.setMeta('cursor', res.cursor);
    });
  }

  /* ------------------------------------------------------------------ conflicts */
  private async putConflictIfNew(c: WireConflict): Promise<void> {
    if (await this.db.conflicts.get(c.id)) return;
    await this.db.conflicts.put({ id: c.id, kind: c.kind, nodeId: c.nodeId, noteDate: c.noteDate, field: c.field, yourValue: c.yourValue, currentValue: c.currentValue, createdAt: Date.parse(c.createdAt), dismissed: 0 });
  }
  async addLocalConflict(c: Omit<LocalConflict, 'id' | 'createdAt' | 'dismissed'>): Promise<void> {
    await this.db.conflicts.put({ ...c, id: newId(), createdAt: this.now(), dismissed: 0 });
  }
  activeConflicts() {
    return this.db.conflicts.where('dismissed').equals(0).sortBy('createdAt');
  }
  async dismissConflict(id: string) {
    await this.db.conflicts.update(id, { dismissed: 1 });
  }
  /** "Restore as new bullet": puts the text the user typed back on the page, as a new bullet at the end. */
  async restoreConflict(c: LocalConflict, fallbackDate: string): Promise<LocalNode | null> {
    const v = c.yourValue as unknown;
    const text = typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { content?: unknown }).content === 'string' ? (v as { content: string }).content : null;
    if (!text) return null;
    const node = await this.createNode({ noteDate: c.noteDate ?? fallbackDate, content: text });
    await this.dismissConflict(c.id);
    return node;
  }
}
