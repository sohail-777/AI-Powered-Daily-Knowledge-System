import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateKeySchema } from '@dks/shared';
import { makeDevice, snapshot, startStack, type Device, type Stack } from '../support/stack';
import { visibleRows } from '../../apps/web/src/domain/outline';

const DAY = '2026-11-24';
let stack: Stack;
beforeAll(async () => { stack = await startStack(); });
afterAll(async () => { await stack.close(); });

async function pair(clock?: () => number) {
  const acct = await stack.newUser();
  const a = await makeDevice(stack, acct, { name: 'laptop', ...(clock ? { clock } : {}) });
  const b = await makeDevice(stack, acct, { name: 'phone', ...(clock ? { clock } : {}) });
  return { acct, a, b };
}
const sync = async (...ds: Device[]) => { for (const d of ds) await d.engine.syncNow(); };

describe('offline edit -> restart -> reconnect -> another device', () => {
  it('the whole story, against the real API and PostgreSQL', async () => {
    const { acct, a, b } = await pair();
    await sync(a, b);

    a.net.online = false;                                                   // 1. laptop goes offline
    const p = await a.store.createNode({ noteDate: DAY, content: 'Offline project', nodeType: 'task' });
    await a.store.createNode({ noteDate: DAY, parentId: p.id, content: 'sub-point typed on the train' });
    await a.engine.syncNow();
    expect(a.engine.getStatus()).toMatchObject({ state: 'offline', pending: 2 });

    const a2 = await a.restart();                                           // 2. app closed and reopened, still offline
    a2.net.online = false;
    expect(await snapshot(a2, DAY)).toEqual(['Offline project <task>', '  sub-point typed on the train']);
    expect(await a2.store.pendingCount()).toBe(2);

    a2.net.online = true;                                                   // 3. back online
    await a2.engine.syncNow();
    expect(a2.engine.getStatus()).toMatchObject({ state: 'synced', pending: 0 });

    await b.engine.syncNow();                                               // 4. the phone receives it, ids intact
    expect(await snapshot(b, DAY)).toEqual(['Offline project <task>', '  sub-point typed on the train']);
    expect((await b.store.getNode(p.id))!.content).toBe('Offline project');
    const server = await stack.db.query('SELECT count(*)::int AS c FROM nodes WHERE workspace_id=$1', [acct.workspaceId]);
    expect(server.rows[0].c).toBe(2);
    [a2, b].forEach((d) => d.stop());
  });

  it('a push whose RESPONSE was lost is retried safely: no duplicates (idempotent op ids)', async () => {
    const { acct, a } = await pair();
    await a.store.createNode({ noteDate: DAY, content: 'once only' });
    // Let the server apply the push, but make the client think it failed.
    const realPush = a.api.push.bind(a.api);
    let first = true;
    a.api.push = async (ops) => { const r = await realPush(ops); if (first) { first = false; throw new TypeError('network down after server applied'); } return r; };
    await a.engine.syncNow();                                               // server has it; client does not know
    expect((await a.store.pendingCount())).toBe(1);
    a.api.push = realPush;
    await a.engine.syncNow();                                               // replay with the same op id
    expect(await a.store.pendingCount()).toBe(0);
    const rows = await stack.db.query('SELECT count(*)::int AS c FROM nodes WHERE workspace_id=$1', [acct.workspaceId]);
    const ops = await stack.db.query("SELECT count(*)::int AS c FROM sync_operations WHERE workspace_id=$1 AND op_type='node.create'", [acct.workspaceId]);
    expect(rows.rows[0].c).toBe(1);
    expect(ops.rows[0].c).toBe(1);
    a.stop();
  });

  it('a large first sync is paged by cursor and later syncs only transfer new changes', async () => {
    const acct = await stack.newUser();
    const a = await makeDevice(stack, acct);
    for (let i = 0; i < 25; i++) await a.store.createNode({ noteDate: DAY, content: `bullet ${i}` });
    await a.engine.syncNow();
    const b = await makeDevice(stack, acct);
    const pulls: number[] = [];
    const realPull = b.api.pull.bind(b.api);
    b.api.pull = async (c, limit) => { pulls.push(c); return realPull(c, 10); }; // small pages
    await b.engine.syncNow();
    expect(pulls.length).toBeGreaterThanOrEqual(3);
    expect((await b.store.dayNodes(DAY)).length).toBe(25);
    pulls.length = 0;
    await b.engine.syncNow();
    expect(pulls).toHaveLength(1);                                            // one cheap request, nothing re-downloaded
    expect(pulls[0]).toBeGreaterThan(0);
    [a, b].forEach((d) => d.stop());
  });
});

describe('conflicts between two devices', () => {
  it('edit vs edit (offline both): converges; loser text is returned to the loser device', async () => {
    const { a, b } = await pair();
    const n = await a.store.createNode({ noteDate: DAY, content: 'original' });
    await sync(a, b);
    a.net.online = false; b.net.online = false;
    await a.store.updateNode(n.id, { content: 'A wrote this first' });
    await new Promise((r) => setTimeout(r, 5));
    await b.store.updateNode(n.id, { content: 'B wrote this later' });
    a.net.online = true; await sync(a);
    b.net.online = true; await sync(b, a);
    expect((await a.store.getNode(n.id))!.content).toBe('B wrote this later');
    expect((await b.store.getNode(n.id))!.content).toBe('B wrote this later');
    const [c] = await a.store.activeConflicts();
    expect(c).toMatchObject({ kind: 'edit_edit', yourValue: 'A wrote this first', currentValue: 'B wrote this later' });
    expect(await b.store.activeConflicts()).toHaveLength(0);
    const restored = await a.store.restoreConflict(c!, DAY);
    await sync(a, b);
    expect((await b.store.getNode(restored!.id))!.content).toBe('A wrote this first');   // nothing was lost
    [a, b].forEach((d) => d.stop());
  });

  it('edits to DIFFERENT fields of one bullet merge with no conflict', async () => {
    const { a, b } = await pair();
    const n = await a.store.createNode({ noteDate: DAY, content: 'task' });
    await sync(a, b);
    a.net.online = false; b.net.online = false;
    await a.store.updateNode(n.id, { content: 'task (renamed on A)' });
    await b.store.updateNode(n.id, { nodeType: 'task', done: true });
    a.net.online = true; b.net.online = true;
    await sync(a, b, a);
    for (const d of [a, b]) expect(await d.store.getNode(n.id)).toMatchObject({ content: 'task (renamed on A)', nodeType: 'task', done: true });
    expect(await a.store.activeConflicts()).toHaveLength(0);
    expect(await b.store.activeConflicts()).toHaveLength(0);
    [a, b].forEach((d) => d.stop());
  });

  it('edit vs delete: the delete wins everywhere, the editor keeps their text and can restore it', async () => {
    const { a, b } = await pair();
    const n = await a.store.createNode({ noteDate: DAY, content: 'to be deleted' });
    await sync(a, b);
    a.net.online = false; b.net.online = false;
    await a.store.deleteNode(n.id);
    await b.store.updateNode(n.id, { content: 'but I improved it' });
    a.net.online = true; await sync(a);
    b.net.online = true; await sync(b, a);
    expect(await snapshot(a, DAY)).toEqual([]);
    expect(await snapshot(b, DAY)).toEqual([]);
    const [c] = await b.store.activeConflicts();
    expect(c).toMatchObject({ kind: 'edit_deleted' });
    expect((await b.store.restoreConflict(c!, DAY))!.content).toBe('but I improved it');
    await sync(b, a);
    expect(await snapshot(a, DAY)).toEqual(['but I improved it']);
    [a, b].forEach((d) => d.stop());
  });

  it('delete of a parent removes its children on every device; a child added meanwhile is reported, not lost', async () => {
    const { a, b } = await pair();
    const parent = await a.store.createNode({ noteDate: DAY, content: 'parent' });
    await a.store.createNode({ noteDate: DAY, parentId: parent.id, content: 'child' });
    await sync(a, b);
    a.net.online = false; b.net.online = false;
    await a.store.deleteNode(parent.id);
    await b.store.createNode({ noteDate: DAY, parentId: parent.id, content: 'new child typed on B' });
    a.net.online = true; await sync(a);
    b.net.online = true; await sync(b, a);
    expect(await snapshot(a, DAY)).toEqual([]);
    expect(await snapshot(b, DAY)).toEqual([]);
    const [c] = await b.store.activeConflicts();
    expect(c).toMatchObject({ kind: 'parent_deleted', yourValue: { content: 'new child typed on B' } });
    [a, b].forEach((d) => d.stop());
  });

  it('concurrent moves that would form a loop are resolved without corrupting the tree', async () => {
    const { a, b } = await pair();
    const x = await a.store.createNode({ noteDate: DAY, content: 'X' });
    const y = await a.store.createNode({ noteDate: DAY, content: 'Y' });
    await sync(a, b);
    a.net.online = false; b.net.online = false;
    await a.store.moveTo(x.id, { parentId: y.id, position: 'V' });
    await b.store.moveTo(y.id, { parentId: x.id, position: 'V' });
    a.net.online = true; await sync(a);
    b.net.online = true; await sync(b, a);
    const sa = await snapshot(a, DAY), sb = await snapshot(b, DAY);
    expect(sa).toEqual(sb);
    expect(sa).toHaveLength(2);                                            // both bullets still visible, no cycle
    [a, b].forEach((d) => d.stop());
  });
});

describe('AI flow end-to-end', () => {
  it('request -> stored output -> review -> apply creates bullets linked to the output; original untouched', async () => {
    const { acct, a, b } = await pair();
    const src = await a.store.createNode({ noteDate: DAY, content: 'Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs.' });
    await sync(a, b);
    const out = await a.api.ai('extract', { noteDate: DAY, input: (await a.store.getNode(src.id))!.content });
    const tasks = (out.output as { tasks: Array<{ title: string; owner: string | null; due: string | null }> }).tasks;
    expect(tasks.some((t) => t.owner === 'Rahul')).toBe(true);
    expect(tasks.some((t) => t.due === 'Friday')).toBe(true);
    await a.store.createMany(DAY, tasks.map((t) => ({ content: t.title, nodeType: 'task' as const, aiOutputId: out.id })));
    await sync(a, b);
    expect((await b.store.getNode(src.id))!.content).toContain('Rahul will handle backend APIs');
    const linked = await stack.db.query('SELECT count(*)::int AS c FROM nodes WHERE workspace_id=$1 AND source_ai_output_id=$2', [acct.workspaceId, out.id]);
    expect(linked.rows[0].c).toBe(tasks.length);
    const applied = await stack.db.query('SELECT applied_at FROM ai_outputs WHERE id=$1', [out.id]);
    expect(applied.rows[0].applied_at).not.toBeNull();
    expect(DateKeySchema.safeParse(DAY).success).toBe(true);
    [a, b].forEach((d) => d.stop());
  });
});

/** Property test: whatever two devices do while apart, after syncing they and the server agree on a valid tree. */
describe('convergence (randomised)', () => {
  const mulberry = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  const SEEDS = Number(process.env['CONVERGENCE_SEEDS'] ?? 8);
  for (const seed of Array.from({ length: SEEDS }, (_, i) => i + 1)) {
    it(`seed ${seed}: two devices, random edits/moves/deletes, random sync points -> identical state`, async () => {
      const rnd = mulberry(seed);
      let logical = 1_800_000_000_000;                       // one shared logical clock: the run is fully deterministic per seed
      const { acct, a, b } = await pair(() => ++logical);
      const devs = [a, b];
      for (let i = 0; i < 4; i++) await a.store.createNode({ noteDate: DAY, content: `seed ${i}` });
      await sync(a, b);

      for (let step = 0; step < Number(process.env['CONVERGENCE_STEPS'] ?? 60); step++) {
        const d = devs[Math.floor(rnd() * 2)]!;
        const live = await d.store.dayNodes(DAY);
        const pick = live.length ? live[Math.floor(rnd() * live.length)]! : null;
        const r = rnd();
        if (!pick || r < 0.2) await d.store.createNode({ noteDate: DAY, content: `n${step}`, parentId: pick && rnd() < 0.5 ? pick.id : null });
        else if (r < 0.4) await d.store.updateNode(pick.id, { content: `edit ${step} by ${d.name}` });
        else if (r < 0.5) await d.store.updateNode(pick.id, { done: !pick.done, nodeType: 'task' });
        else if (r < 0.62) await d.store.indent(pick.id);
        else if (r < 0.72) await d.store.outdent(pick.id);
        else if (r < 0.82) await d.store.move(pick.id, rnd() < 0.5 ? 'up' : 'down');
        else if (r < 0.9 && live.length > 3) await d.store.deleteNode(pick.id);
        else await d.store.updateNode(pick.id, { tags: ['Engineering'] });
        if (rnd() < 0.15) { d.net.online = true; await d.engine.syncNow(); }
        else if (rnd() < 0.15) d.net.online = false;
      }
      a.net.online = true; b.net.online = true;
      await sync(a, b, a, b, a);

      expect(await snapshot(a, DAY)).toEqual(await snapshot(b, DAY));
      // and equals what the server holds
      const srv = await stack.db.query<{ id: string; content: string; parent_id: string | null; position: string; done: boolean }>(
        'SELECT id, content, parent_id, position, done FROM nodes WHERE workspace_id=$1 AND deleted_at IS NULL', [acct.workspaceId]);
      const serverVisible = visibleRows(srv.rows.map((x) => ({ id: x.id, parentId: x.parent_id, position: x.position, deleted: 0 as const, content: x.content, done: x.done })));
      const local = visibleRows(await a.store.dayNodes(DAY));
      expect(local.map((x) => x.node.id)).toEqual(serverVisible.map((x) => x.node.id));
      // no bullet is its own ancestor (the tree is valid)
      const byId = new Map(srv.rows.map((x) => [x.id, x]));
      for (const row of srv.rows) {
        const seen = new Set<string>();
        for (let cur: string | null = row.id; cur; cur = byId.get(cur)?.parent_id ?? null) { expect(seen.has(cur)).toBe(false); seen.add(cur); }
      }
      expect(await a.store.pendingCount()).toBe(0);
      expect(await b.store.pendingCount()).toBe(0);
      [a, b].forEach((d) => d.stop());
    });
  }
});
