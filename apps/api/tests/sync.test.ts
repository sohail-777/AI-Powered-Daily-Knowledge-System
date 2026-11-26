import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { keyBetween, newId } from '@dks/shared';
import { DAY, DEV_A, DEV_B, clean, createOp, deleteOp, pull, push, signup, startHarness, updateOp, type Account, type Harness } from './helpers';

let h: Harness;
let a: Account;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });
beforeEach(async () => { await clean(h.db); a = await signup(h.app); });

describe('push: idempotency and retry', () => {
  it('creates a node with the client-generated id and creates the daily page', async () => {
    const id = newId();
    const r = await push(h.app, a, DEV_A, [createOp(id)]);
    expect(r.results[0]!.status).toBe('applied');
    const p = await pull(h.app, a, DEV_B);
    expect(p.nodes.map((n) => n.id)).toEqual([id]);
    expect(p.notes).toHaveLength(1);
    expect(p.notes[0]!.date).toBe(DAY);
  });

  it('applying the same operation twice has no effect (duplicate op id)', async () => {
    const id = newId();
    const op = createOp(id);
    const first = await push(h.app, a, DEV_A, [op]);
    const second = await push(h.app, a, DEV_A, [op]);
    expect(first.results[0]!.status).toBe('applied');
    expect(second.results[0]!.status).toBe('duplicate');
    expect(second.serverCursor).toBe(first.serverCursor); // nothing was written the second time
    const n = await h.db.query('SELECT count(*)::int AS c FROM nodes WHERE id=$1', [id]);
    expect(n.rows[0].c).toBe(1);
    const ops = await h.db.query('SELECT count(*)::int AS c FROM sync_operations WHERE op_id=$1', [op.opId]);
    expect(ops.rows[0].c).toBe(1);
  });

  it('replaying an UPDATE does not bump the version or re-apply', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    const up = updateOp(id, { content: 'edited' });
    const r1 = await push(h.app, a, DEV_A, [up]);
    const r2 = await push(h.app, a, DEV_A, [up, up]);
    expect(r1.results[0]!.status).toBe('applied');
    expect(r2.results.map((x) => x.status)).toEqual(['duplicate', 'duplicate']);
    expect(r2.serverCursor).toBe(r1.serverCursor);
  });

  it('creating the same node id again with a NEW op id is a harmless no-op', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    const r = await push(h.app, a, DEV_A, [createOp(id, { content: 'other' })]);
    expect(r.results[0]).toMatchObject({ status: 'noop', reason: 'already_exists' });
    const n = await h.db.query('SELECT content FROM nodes WHERE id=$1', [id]);
    expect(n.rows[0].content).toBe('hello');
  });

  it('a permanently invalid op is rejected and does not block the ops behind it', async () => {
    const good = newId();
    const bad = createOp(newId(), { parentId: null, nodeType: 'text' });
    // valid for the schema but violates a DB constraint: a link target that is not a node is nulled, so use a bad parent on another page instead
    const parent = newId();
    await push(h.app, a, DEV_A, [createOp(parent, { noteDate: '2026-11-20' })]);
    const wrongPage = createOp(newId(), { parentId: parent, noteDate: DAY });
    const r = await push(h.app, a, DEV_A, [wrongPage, createOp(good), bad]);
    expect(r.results.map((x) => x.status)).toEqual(['rejected', 'applied', 'applied']);
    expect(r.results[0]!.reason).toBe('parent_on_other_page');
    // the rejected op is remembered: replaying returns the same answer
    const again = await push(h.app, a, DEV_A, [wrongPage]);
    expect(again.results[0]!.status).toBe('duplicate');
  });

  it('refuses malformed pushes with a consistent error body', async () => {
    const res = await request(h.app).post('/api/sync/push').set(a.auth).send({ deviceId: 'nope', ops: [] }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    await request(h.app).post('/api/sync/push').send({}).expect(401);
  });

  it("a device id registered to another account is refused", async () => {
    const b = await signup(h.app);
    await push(h.app, a, DEV_A, [createOp(newId())]);
    const res = await request(h.app).post('/api/sync/push').set(b.auth).send({ deviceId: DEV_A, ops: [createOp(newId())] }).expect(409);
    expect(res.body.error.code).toBe('DEVICE_CONFLICT');
  });
});

describe('pull: cursor', () => {
  it('returns only changes after the cursor', async () => {
    const n1 = newId(), n2 = newId();
    await push(h.app, a, DEV_A, [createOp(n1)]);
    const first = await pull(h.app, a, DEV_B);
    expect(first.nodes.map((n) => n.id)).toEqual([n1]);
    await push(h.app, a, DEV_A, [createOp(n2, { position: 'W' })]);
    const second = await pull(h.app, a, DEV_B, first.cursor);
    expect(second.nodes.map((n) => n.id)).toEqual([n2]); // NOT a full re-download
    const third = await pull(h.app, a, DEV_B, second.cursor);
    expect(third.nodes).toEqual([]);
    expect(third.cursor).toBe(second.cursor);
  });

  it('pages without skipping rows and the cursor never goes backwards', async () => {
    const ids = Array.from({ length: 7 }, () => newId());
    let prev: string | null = null;
    const ops = ids.map((id) => { const pos = keyBetween(prev, null); prev = pos; return createOp(id, { position: pos }); });
    await push(h.app, a, DEV_A, ops);
    const seen: string[] = [];
    let cursor = 0;
    for (let i = 0; i < 10; i++) {
      const p = await pull(h.app, a, DEV_B, cursor, 3);
      expect(p.cursor).toBeGreaterThanOrEqual(cursor);
      seen.push(...p.nodes.map((n) => n.id));
      cursor = p.cursor;
      if (!p.hasMore) break;
    }
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("does not leak another account's data", async () => {
    const b = await signup(h.app);
    await push(h.app, a, DEV_A, [createOp(newId())]);
    const p = await pull(h.app, b, DEV_B);
    expect(p.nodes).toEqual([]);
  });
});

describe('deletion', () => {
  it('delete propagates as a tombstone and removes children with the parent', async () => {
    const p = newId(), c1 = newId(), c2 = newId(), gc = newId();
    await push(h.app, a, DEV_A, [
      createOp(p), createOp(c1, { parentId: p }), createOp(c2, { parentId: p, position: 'W' }), createOp(gc, { parentId: c1 }),
    ]);
    const before = await pull(h.app, a, DEV_B);
    await push(h.app, a, DEV_A, [deleteOp(p, 1)]);
    const after = await pull(h.app, a, DEV_B, before.cursor);
    expect(after.nodes.map((n) => n.id).sort()).toEqual([p, c1, c2, gc].sort());
    expect(after.nodes.every((n) => n.deleted)).toBe(true);
    const versions = after.nodes.map((n) => n.version);
    expect(new Set(versions).size).toBe(versions.length); // unique version per row so pages can never split a group
  });

  it('deleting twice or deleting an unknown node is a no-op', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    await push(h.app, a, DEV_A, [deleteOp(id, 1)]);
    const r = await push(h.app, a, DEV_A, [deleteOp(id, 1), deleteOp(newId())]);
    expect(r.results.map((x) => x.status)).toEqual(['noop', 'noop']);
  });
});

describe('conflict rule: edit vs edit', () => {
  it('different fields of the same node merge with no conflict', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    const base = (await pull(h.app, a, DEV_A)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'from A' }, base)]);
    const r = await push(h.app, a, DEV_B, [updateOp(id, { done: true, nodeType: 'task' }, base)]);
    expect(r.results[0]!.status).toBe('applied');
    const n = (await pull(h.app, a, DEV_B)).nodes[0]!;
    expect(n).toMatchObject({ content: 'from A', done: true, nodeType: 'task' });
    expect((await pull(h.app, a, DEV_A)).conflicts).toEqual([]);
  });

  it('same field, concurrent: the later timestamp wins and the loser value is delivered to the loser device', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { content: 'original' })]);
    const base = (await pull(h.app, a, DEV_A)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'A edit' }, base, newId(), 5_000)]);
    // B was offline: its edit is concurrent (base) but LATER in time, so B wins and A's text is preserved for A
    const r = await push(h.app, a, DEV_B, [updateOp(id, { content: 'B edit' }, base, newId(), 9_000)]);
    expect(r.results[0]!.status).toBe('conflict');
    const node = (await pull(h.app, a, DEV_B)).nodes[0]!;
    expect(node.content).toBe('B edit');
    const forA = await pull(h.app, a, DEV_A, 0);
    expect(forA.conflicts).toHaveLength(1);
    expect(forA.conflicts[0]).toMatchObject({ kind: 'edit_edit', field: 'content', yourValue: 'A edit', currentValue: 'B edit', nodeId: id });
    expect((await pull(h.app, a, DEV_B)).conflicts).toEqual([]);
  });

  it('same field, concurrent: an EARLIER timestamp arriving late loses; its value comes back to the pushing device', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { content: 'original' })]);
    const base = (await pull(h.app, a, DEV_A)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'newer' }, base, newId(), 9_000)]);
    const r = await push(h.app, a, DEV_B, [updateOp(id, { content: 'older' }, base, newId(), 5_000)]);
    expect(r.results[0]!.status).toBe('conflict');
    expect((await pull(h.app, a, DEV_A)).nodes[0]!.content).toBe('newer');
    const forB = await pull(h.app, a, DEV_B);
    expect(forB.conflicts[0]).toMatchObject({ kind: 'edit_edit', yourValue: 'older', currentValue: 'newer' });
  });

  it('an edit made AFTER seeing the latest version always applies, even with a skewed clock', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'A' }, 1, newId(), 9_000_000)]);
    const seen = (await pull(h.app, a, DEV_B)).nodes[0]!.version;
    const r = await push(h.app, a, DEV_B, [updateOp(id, { content: 'B after seeing A' }, seen, newId(), 1)]);
    expect(r.results[0]!.status).toBe('applied');
    expect((await pull(h.app, a, DEV_A)).nodes.find((n) => n.id === id)!.content).toBe('B after seeing A');
  });

  it('concurrent identical edits converge without a conflict', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    const base = (await pull(h.app, a, DEV_A)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { done: true }, base)]);
    const r = await push(h.app, a, DEV_B, [updateOp(id, { done: true }, base)]);
    expect(r.results[0]!.status).toBe('noop');
  });
});

describe('losing device converges', () => {
  it('when an incoming edit loses, the node is re-delivered on the next pull so the loser\'s local copy is corrected', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { content: 'original' })]);
    const base = (await pull(h.app, a, DEV_B)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'winner' }, base, newId(), 9_000)]);
    const cursorAfterWinner = (await pull(h.app, a, DEV_B)).cursor;   // B has now pulled past the winning change
    await push(h.app, a, DEV_B, [updateOp(id, { content: 'late loser' }, base, newId(), 5_000)]);
    const next = await pull(h.app, a, DEV_B, cursorAfterWinner);
    expect(next.nodes.map((n) => [n.id, n.content])).toEqual([[id, 'winner']]);
  });

  it('a blocked move (cycle) is also re-delivered, so the moving device drops its impossible local placement', async () => {
    const x = newId(), y = newId();
    await push(h.app, a, DEV_A, [createOp(x), createOp(y, { position: 'W' })]);
    const base = (await pull(h.app, a, DEV_A)).nodes.reduce((m, n) => Math.max(m, n.version), 0);
    await push(h.app, a, DEV_A, [updateOp(x, { placement: { parentId: y, position: 'V' } }, base)]);
    const cursor = (await pull(h.app, a, DEV_B)).cursor;
    await push(h.app, a, DEV_B, [updateOp(y, { placement: { parentId: x, position: 'V' } }, base)]);
    const next = await pull(h.app, a, DEV_B, cursor);
    expect(next.nodes.find((n) => n.id === y)).toMatchObject({ parentId: null });
  });
});

describe('conflict rule: edit vs delete', () => {
  it('edit after the node was deleted elsewhere: delete wins, edit text is returned to the editor', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { content: 'doomed' })]);
    const base = (await pull(h.app, a, DEV_B)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [deleteOp(id, base)]);
    const r = await push(h.app, a, DEV_B, [updateOp(id, { content: 'my precious edit' }, base)]);
    expect(r.results[0]).toMatchObject({ status: 'conflict', reason: 'node_deleted' });
    expect((await pull(h.app, a, DEV_B)).nodes[0]!.deleted).toBe(true);
    const c = (await pull(h.app, a, DEV_B)).conflicts[0]!;
    expect(c.kind).toBe('edit_deleted');
    expect((c.yourValue as { content: string }).content).toBe('my precious edit');
  });

  it('delete after another device edited the node: delete wins, the editor is told what was removed', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { content: 'v1' })]);
    const base = (await pull(h.app, a, DEV_B)).nodes[0]!.version;
    await push(h.app, a, DEV_A, [updateOp(id, { content: 'v2 edited on A' }, base)]);
    const r = await push(h.app, a, DEV_B, [deleteOp(id, base)]); // B had not seen v2
    expect(r.results[0]!.status).toBe('applied');
    const forA = (await pull(h.app, a, DEV_A)).conflicts;
    expect(forA).toHaveLength(1);
    expect(forA[0]).toMatchObject({ kind: 'deleted_after_edit', nodeId: id });
    expect((forA[0]!.yourValue as { content: string }).content).toBe('v2 edited on A');
  });

  it('a bullet created under a parent deleted elsewhere is not lost silently', async () => {
    const parent = newId();
    await push(h.app, a, DEV_A, [createOp(parent)]);
    await push(h.app, a, DEV_A, [deleteOp(parent, 1)]);
    const r = await push(h.app, a, DEV_B, [createOp(newId(), { parentId: parent, content: 'child typed offline' })]);
    expect(r.results[0]).toMatchObject({ status: 'conflict', reason: 'parent_deleted' });
    const c = (await pull(h.app, a, DEV_B)).conflicts[0]!;
    expect(c.kind).toBe('parent_deleted');
    expect((c.yourValue as { content: string }).content).toBe('child typed offline');
  });
});

describe('hierarchy and ordering', () => {
  it('concurrent moves that would create a cycle are prevented', async () => {
    const x = newId(), y = newId();
    await push(h.app, a, DEV_A, [createOp(x), createOp(y, { position: 'W' })]);
    const base = (await pull(h.app, a, DEV_A)).nodes.reduce((m, n) => Math.max(m, n.version), 0);
    const r1 = await push(h.app, a, DEV_A, [updateOp(x, { placement: { parentId: y, position: 'V' } }, base)]);
    const r2 = await push(h.app, a, DEV_B, [updateOp(y, { placement: { parentId: x, position: 'V' } }, base)]);
    expect(r1.results[0]!.status).toBe('applied');
    expect(r2.results[0]!.status).toBe('conflict');
    const nodes = (await pull(h.app, a, DEV_A)).nodes;
    expect(nodes.find((n) => n.id === x)!.parentId).toBe(y);
    expect(nodes.find((n) => n.id === y)!.parentId).toBeNull();
    expect((await pull(h.app, a, DEV_B)).conflicts[0]!.kind).toBe('cycle_prevented');
  });

  it('indent/outdent/reorder persist: placement is stored as parent + position', async () => {
    const p = newId(), c = newId();
    await push(h.app, a, DEV_A, [createOp(p), createOp(c, { position: 'W' })]);
    await push(h.app, a, DEV_A, [updateOp(c, { placement: { parentId: p, position: 'V' } }, 1)]);
    let n = (await pull(h.app, a, DEV_B)).nodes.find((x) => x.id === c)!;
    expect(n).toMatchObject({ parentId: p, position: 'V' });
    await push(h.app, a, DEV_A, [updateOp(c, { placement: { parentId: null, position: 'X' } }, n.version)]);
    n = (await pull(h.app, a, DEV_B)).nodes.find((x) => x.id === c)!;
    expect(n).toMatchObject({ parentId: null, position: 'X' });
  });

  it('tags are synced and tag provenance rows are written', async () => {
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id, { tags: ['Engineering', 'my-custom'] })]);
    const n = (await pull(h.app, a, DEV_B)).nodes[0]!;
    expect(n.tags.sort()).toEqual(['Engineering', 'my-custom']);
    const cat = await h.db.query("SELECT is_category FROM tags WHERE workspace_id=$1 AND name='Engineering'", [a.workspaceId]);
    expect(cat.rowCount).toBe(1); // reused the seeded category tag, no duplicate
  });
});
