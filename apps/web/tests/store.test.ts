import { beforeEach, describe, expect, it } from 'vitest';
import { DAY, dayContents, signedInDevice } from './helpers';
import { visibleRows } from '../src/domain/outline';
import type { SyncOp } from '@dks/shared';

const ops = async (d: Awaited<ReturnType<typeof signedInDevice>>) => (await d.db.outbox.orderBy('seq').toArray()).map((r) => r.op);
const types = (o: SyncOp[]) => o.map((x) => x.type);

describe('local-first writes (no network involved)', () => {
  let d: Awaited<ReturnType<typeof signedInDevice>>;
  beforeEach(async () => { d = await signedInDevice(); });

  it('one page per date: ensureNote is idempotent and announces once', async () => {
    const a = await d.store.ensureNote(DAY, { announce: true });
    const b = await d.store.ensureNote(DAY, { announce: true });
    expect(b.id).toBe(a.id);
    expect(await d.db.notes.count()).toBe(1);
    expect(types(await ops(d))).toEqual(['note.ensure']);
  });

  it('creates bullets with client-generated ids and persists type, content, parent and order', async () => {
    const a = await d.store.createNode({ noteDate: DAY, content: 'A' });
    const b = await d.store.createNode({ noteDate: DAY, content: 'B' });
    const c = await d.store.createNode({ noteDate: DAY, parentId: a.id, content: 'A child', nodeType: 'task' });
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    const rows = visibleRows(await d.store.dayNodes(DAY)).map((r) => `${r.depth}:${r.node.content}:${r.node.nodeType}`);
    expect(rows).toEqual(['0:A:text', '1:A child:task', '0:B:text']);
  });

  it('indent / outdent / reorder persist across a browser restart', async () => {
    const a = await d.store.createNode({ noteDate: DAY, content: 'A' });
    const b = await d.store.createNode({ noteDate: DAY, content: 'B' });
    const c = await d.store.createNode({ noteDate: DAY, content: 'C' });
    expect(await d.store.indent(b.id)).toBe(true);   // B under A
    expect(await d.store.indent(c.id)).toBe(true);   // C under A (after B)
    expect(await d.store.move(c.id, 'up')).toBe(true); // C before B
    expect(await d.store.outdent(b.id)).toBe(true);  // B after A
    const fresh = d.reopen().store;                  // "restart": new connection to the same IndexedDB
    const rows = visibleRows(await fresh.dayNodes(DAY)).map((r) => `${r.depth}:${r.node.content}`);
    expect(rows).toEqual(['0:A', '1:C', '0:B']);
    expect(a.id).toBeTruthy();
  });

  it('data and the pending queue survive a restart (offline create + refresh)', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'written offline' });
    const re = d.reopen();
    expect(await dayContents(re.store)).toEqual(['written offline']);
    expect(await re.store.pendingCount()).toBe(1);
  });

  it('typing a sentence queues ONE op: edits fold into the waiting op', async () => {
    const n = await d.store.createNode({ noteDate: DAY, content: '' });
    for (const text of ['H', 'He', 'Hel', 'Hell', 'Hello']) await d.store.updateNode(n.id, { content: text });
    const q = await ops(d);
    expect(types(q)).toEqual(['node.create']);
    expect(q[0]!.type === 'node.create' && q[0]!.node.content).toBe('Hello');
  });

  it('edits after the create is in flight become a separate update op (never folded into a sent op)', async () => {
    const n = await d.store.createNode({ noteDate: DAY, content: 'x' });
    await d.store.claimBatch(10); // simulate: create is being sent
    await d.store.updateNode(n.id, { content: 'x edited' });
    await d.store.updateNode(n.id, { content: 'x edited again' });
    const q = await d.db.outbox.orderBy('seq').toArray();
    expect(q.map((r) => `${r.op.type}:${r.status}`)).toEqual(['node.create:sending', 'node.update:pending']);
    expect(q[1]!.op.type === 'node.update' && q[1]!.op.patch.content).toBe('x edited again');
  });

  it('does not fold a MOVE into an older op when another op was queued in between (would run before its new parent exists)', async () => {
    const n = await d.store.createNode({ noteDate: DAY, content: 'n' });
    await d.store.claimBatch(10); await d.store.ackOps([(await d.db.outbox.toArray())[0]!.opId]); // n is on the server
    await d.store.updateNode(n.id, { content: 'edit' });                 // update op #1 (pending)
    const parent = await d.store.createNode({ noteDate: DAY, content: 'parent' }); // create op #2
    await d.store.moveTo(n.id, { parentId: parent.id, position: 'V' });  // must NOT merge into op #1
    const q = await ops(d);
    expect(types(q)).toEqual(['node.update', 'node.create', 'node.update']);
  });

  it('delete of a never-synced subtree cancels its ops entirely (nothing is sent)', async () => {
    const a = await d.store.createNode({ noteDate: DAY, content: 'A' });
    await d.store.createNode({ noteDate: DAY, parentId: a.id, content: 'child' });
    expect(await d.store.deleteNode(a.id)).toBe(2);
    expect(await ops(d)).toEqual([]);
    expect(await d.store.dayNodes(DAY)).toEqual([]);
  });

  it('delete of a synced subtree queues one delete per synced bullet (root first) so the server ends exactly where this device is', async () => {
    const a = await d.store.createNode({ noteDate: DAY, content: 'A' });
    const k = await d.store.createNode({ noteDate: DAY, parentId: a.id, content: 'kid' });
    await d.store.claimBatch(10); await d.db.outbox.clear(); // pretend both reached the server
    await d.db.nodes.update(a.id, { serverVersion: 5 });
    await d.db.nodes.update(k.id, { serverVersion: 6 });
    await d.store.deleteNode(a.id);
    const q = await ops(d);
    expect(q).toHaveLength(2);
    expect(q[0]).toMatchObject({ type: 'node.delete', nodeId: a.id, baseVersion: 5 });
    expect(q[1]).toMatchObject({ type: 'node.delete', nodeId: k.id, baseVersion: 6 });
    expect((await d.db.nodes.get(k.id))!.deleted).toBe(1);
  });

  it('a bullet the server refused to create is removed locally too (its text stays in the conflicts list)', async () => {
    const n = await d.store.createNode({ noteDate: DAY, content: 'refused' });
    await d.store.discardUnsynced([n.id]);
    expect(await d.store.dayNodes(DAY)).toEqual([]);
  });

  it('Enter splits text at the caret; a bullet with visible children gets the new bullet as FIRST child', async () => {
    const a = await d.store.createNode({ noteDate: DAY, content: 'HelloWorld' });
    const second = await d.store.splitNode(a.id, 5);
    expect(await dayContents(d.store)).toContain('Hello');
    expect(second!.content).toBe('World');
    const p = await d.store.createNode({ noteDate: DAY, content: 'P' });
    await d.store.createNode({ noteDate: DAY, parentId: p.id, content: 'existing child' });
    const fresh = await d.store.splitNode(p.id, 1);
    expect(fresh!.parentId).toBe(p.id);
    const rows = visibleRows(await d.store.dayNodes(DAY)).filter((r) => r.node.parentId === p.id).map((r) => r.node.content);
    expect(rows).toEqual(['', 'existing child']);
  });

  it('task continues as task on split; collapse and tags are plain updates', async () => {
    const t = await d.store.createNode({ noteDate: DAY, content: 'todo', nodeType: 'task' });
    expect((await d.store.splitNode(t.id, 4))!.nodeType).toBe('task');
    await d.store.addTags([t.id], ['Engineering', 'Tasks']);
    expect((await d.store.getNode(t.id))!.tags).toEqual(['Engineering', 'Tasks']);
  });

  it('createMany appends several bullets in order at the end of the page', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'existing' });
    await d.store.createMany(DAY, [{ content: 'one' }, { content: 'two', nodeType: 'task' }, { content: 'three' }]);
    expect(visibleRows(await d.store.dayNodes(DAY)).map((r) => r.node.content)).toEqual(['existing', 'one', 'two', 'three']);
  });

  it('the bullet id never changes (stable client id)', async () => {
    const n = await d.store.createNode({ noteDate: DAY, content: 'x' });
    await d.store.updateNode(n.id, { content: 'y', nodeType: 'idea' });
    await d.store.indent(n.id);
    expect((await d.store.dayNodes(DAY)).map((x) => x.id)).toEqual([n.id]);
  });

  it('conflict restore puts the lost text back as a new bullet and dismisses the notice', async () => {
    await d.store.addLocalConflict({ kind: 'rejected', nodeId: 'x', noteDate: DAY, field: null, yourValue: { content: 'rescued' }, currentValue: null });
    const [c] = await d.store.activeConflicts();
    const node = await d.store.restoreConflict(c!, DAY);
    expect(node!.content).toBe('rescued');
    expect(await d.store.activeConflicts()).toHaveLength(0);
  });
});
