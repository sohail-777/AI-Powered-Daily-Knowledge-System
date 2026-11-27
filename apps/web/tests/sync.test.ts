import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId, SYNC_BACKOFF, type OpResult, type PullResponse, type PushResponse, type SyncOp, type WireNode } from '@dks/shared';
import { SyncEngine } from '../src/sync/syncEngine';
import { ApiError, NetworkError, type RemoteApi } from '../src/sync/remoteApi';
import { backoffDelay } from '../src/sync/backoff';
import { deriveState, initialStatus, statusLabel } from '../src/sync/syncStatus';
import { DAY, signedInDevice } from './helpers';

class FakeApi {
  mode: 'ok' | 'network' | 'http500' | 'unauthorized' = 'ok';
  seenBatches: string[][] = [];
  statusFor: (op: SyncOp) => OpResult['status'] = () => 'applied';
  pulls: PullResponse[] = [];
  pullCursors: number[] = [];
  async push(ops: SyncOp[]): Promise<PushResponse> {
    this.seenBatches.push(ops.map((o) => o.opId));
    this.fail();
    return { results: ops.map((o) => ({ opId: o.opId, status: this.statusFor(o), reason: 'x' })), serverCursor: 1 };
  }
  async pull(cursor: number): Promise<PullResponse> {
    this.pullCursors.push(cursor);
    this.fail();
    return this.pulls.shift() ?? { nodes: [], notes: [], conflicts: [], cursor, hasMore: false };
  }
  private fail() {
    if (this.mode === 'network') throw new NetworkError();
    if (this.mode === 'http500') throw new ApiError(500, 'INTERNAL', 'Something went wrong');
    if (this.mode === 'unauthorized') throw new ApiError(401, 'UNAUTHORIZED', 'nope');
  }
}

const wire = (over: Partial<WireNode> & { id: string }): WireNode => ({
  noteDate: DAY, parentId: null, position: 'V', nodeType: 'text', content: 'remote', done: false, collapsed: false, tags: [],
  linkTargetId: null, aiOutputId: null, deleted: false, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
});

describe('SyncEngine', () => {
  let d: Awaited<ReturnType<typeof signedInDevice>>;
  let api: FakeApi;
  let engine: SyncEngine;
  beforeEach(async () => {
    d = await signedInDevice();
    api = new FakeApi();
    engine = new SyncEngine(d.store, api as unknown as RemoteApi, { pollMs: 0, pushDebounceMs: 0, isOnline: () => true, random: () => 0.5 });
  });
  afterEach(() => engine.stop());

  it('pushes queued ops, removes them when acknowledged, and ends synced', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'a' });
    await d.store.createNode({ noteDate: DAY, content: 'b' });
    await engine.syncNow();
    expect(api.seenBatches).toHaveLength(1);
    expect(api.seenBatches[0]).toHaveLength(2);
    expect(await d.store.pendingCount()).toBe(0);
    expect(engine.getStatus()).toMatchObject({ state: 'synced', pending: 0, error: null });
  });

  it('network failure: nothing is lost, status is offline with the pending count', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'offline note' });
    api.mode = 'network';
    await engine.syncNow();
    expect(engine.getStatus()).toMatchObject({ state: 'offline', online: false, pending: 1 });
    expect(await d.store.pendingCount()).toBe(1);
    expect((await d.db.outbox.toArray())[0]!.status).toBe('pending'); // released, ready to retry
  });

  it('retry after failure re-sends the SAME op ids (so the server can de-duplicate) and then reaches synced', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    api.mode = 'network';
    await engine.syncNow();
    api.mode = 'ok';
    await engine.syncNow();
    expect(api.seenBatches).toHaveLength(2);
    expect(api.seenBatches[1]).toEqual(api.seenBatches[0]);
    expect(engine.getStatus().state).toBe('synced');
  });

  it('server error: error state, retry time announced, ops kept; a later success clears the error', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    api.mode = 'http500';
    await engine.syncNow();
    const s = engine.getStatus();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/went wrong/);
    expect(s.nextRetryAt).toBeGreaterThan(Date.now());
    expect(statusLabel(s)).toMatch(/Sync error · will retry in \d+s/);
    expect(await d.store.pendingCount()).toBe(1);
    api.mode = 'ok';
    await engine.syncNow();
    expect(engine.getStatus()).toMatchObject({ state: 'synced', error: null });
  });

  it('expired session is reported, not retried forever', async () => {
    let called = 0;
    engine.onUnauthorized = () => { called++; };
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    api.mode = 'unauthorized';
    await engine.syncNow();
    expect(called).toBe(1);
    expect(engine.getStatus().error).toMatch(/session expired/i);
    expect(await d.store.pendingCount()).toBe(1);
  });

  it('a replayed op acknowledged as "duplicate" is simply removed from the queue', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    api.statusFor = () => 'duplicate';
    await engine.syncNow();
    expect(await d.store.pendingCount()).toBe(0);
  });

  it('a permanently rejected op is dropped but its text is kept in the conflicts list (never silent)', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'precious' });
    api.statusFor = () => 'rejected';
    await engine.syncNow();
    expect(await d.store.pendingCount()).toBe(0);
    const [c] = await d.store.activeConflicts();
    expect(c).toMatchObject({ kind: 'rejected', yourValue: { content: 'precious' } });
  });

  it('on start, ops left "sending" by a crash or refresh go back to pending', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    await d.store.claimBatch(10);
    expect((await d.db.outbox.toArray())[0]!.status).toBe('sending');
    await engine.start();
    await engine.syncNow(); // joins the first sync that start() kicked off
    expect(api.seenBatches.flat()).toHaveLength(1); // resent after recovery
    expect(await d.store.pendingCount()).toBe(0);
  });

  it('simulated offline blocks sync and does not touch the queue; turning it off syncs', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    engine.setSimulatedOffline(true);
    await engine.syncNow();
    expect(api.seenBatches).toHaveLength(0);
    expect(engine.getStatus()).toMatchObject({ state: 'offline', online: false, pending: 1, simulatedOffline: true });
    engine.setSimulatedOffline(false);
    await engine.syncNow();
    expect(engine.getStatus().state).toBe('synced');
  });

  it('turning simulated offline on during an in-flight sync keeps the status offline', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const realPush = api.push.bind(api);
    api.push = async (ops) => { await gate; return realPush(ops); };
    const running = engine.syncNow();
    await new Promise((r) => setTimeout(r, 10));
    engine.setSimulatedOffline(true);
    release();
    await running;
    expect(engine.getStatus()).toMatchObject({ state: 'offline', online: false, simulatedOffline: true });
  });

  it('notifyLocalChange updates the pending count immediately', async () => {
    await d.store.createNode({ noteDate: DAY, content: 'x' });
    engine.notifyLocalChange();
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.getStatus().pending).toBeGreaterThanOrEqual(1);
  });

  it('pull pages until hasMore is false and stores the cursor (never re-downloads from 0)', async () => {
    const a = newId(), b = newId();
    api.pulls = [
      { nodes: [wire({ id: a, version: 3 })], notes: [], conflicts: [], cursor: 3, hasMore: true },
      { nodes: [wire({ id: b, version: 5, position: 'W' })], notes: [], conflicts: [], cursor: 5, hasMore: false },
    ];
    await engine.syncNow();
    expect(api.pullCursors).toEqual([0, 3]);
    expect(await d.store.cursor()).toBe(5);
    await engine.syncNow();
    expect(api.pullCursors.at(-1)).toBe(5);
    expect((await d.store.dayNodes(DAY)).map((n) => n.id).sort()).toEqual([a, b].sort());
  });

  it('pulled changes older than what we already have are ignored (idempotent apply)', async () => {
    const id = newId();
    await d.store.applyPull({ nodes: [wire({ id, version: 10, content: 'newer' })], notes: [], conflicts: [], cursor: 10, hasMore: false });
    await d.store.applyPull({ nodes: [wire({ id, version: 4, content: 'older' })], notes: [], conflicts: [], cursor: 10, hasMore: false });
    expect((await d.store.getNode(id))!.content).toBe('newer');
  });

  it('remote change + still-pending local edit: the local edit is re-applied on top (rebase) and baseVersion advances', async () => {
    const id = newId();
    await d.store.applyPull({ nodes: [wire({ id, version: 2, content: 'base', done: false })], notes: [], conflicts: [], cursor: 2, hasMore: false });
    await d.store.updateNode(id, { content: 'my local edit' });
    await d.store.applyPull({ nodes: [wire({ id, version: 7, content: 'remote edit', done: true })], notes: [], conflicts: [], cursor: 7, hasMore: false });
    const n = (await d.store.getNode(id))!;
    expect(n).toMatchObject({ content: 'my local edit', done: true, serverVersion: 7 }); // my content on top, their done flag kept
    const op = (await d.db.outbox.toArray())[0]!.op;
    expect(op.type === 'node.update' && op.baseVersion).toBe(2); // honest about what the edit was based on
  });

  it('a pulled tombstone removes the bullet locally; conflicts from the server are stored once', async () => {
    const id = newId();
    await d.store.applyPull({ nodes: [wire({ id, version: 2 })], notes: [], conflicts: [], cursor: 2, hasMore: false });
    const conflict = { id: newId(), kind: 'edit_edit' as const, nodeId: id, noteDate: DAY, field: 'content', yourValue: 'mine', currentValue: 'theirs', createdAt: new Date().toISOString() };
    const page: PullResponse = { nodes: [wire({ id, version: 3, deleted: true })], notes: [], conflicts: [conflict], cursor: 3, hasMore: false };
    await d.store.applyPull(page);
    await d.store.applyPull(page);
    expect(await d.store.dayNodes(DAY)).toEqual([]);
    expect(await d.store.activeConflicts()).toHaveLength(1);
  });
});

describe('backoff and status', () => {
  it('doubles from 1s to a 30s ceiling, with bounded jitter', () => {
    const mid = () => 0.5;
    expect([1, 2, 3, 4, 5, 6, 10].map((n) => backoffDelay(n, mid))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(backoffDelay(3, () => 0)).toBe(Math.round(4000 * (1 - SYNC_BACKOFF.jitter)));
    expect(backoffDelay(3, () => 1)).toBe(Math.round(4000 * (1 + SYNC_BACKOFF.jitter)));
    expect(backoffDelay(20, () => 1)).toBeLessThanOrEqual(30000);
  });
  it('derives the five badge states with precedence offline > syncing > error > pending > synced', () => {
    const base = { online: true, pending: 0, error: null as string | null, syncing: false };
    expect(deriveState(base)).toBe('synced');
    expect(deriveState({ ...base, pending: 3 })).toBe('pending');
    expect(deriveState({ ...base, pending: 3, syncing: true })).toBe('syncing');
    expect(deriveState({ ...base, error: 'x', pending: 3 })).toBe('error');
    expect(deriveState({ ...base, online: false, error: 'x', syncing: true })).toBe('offline');
  });
  it('labels match the design wireframe wording and always carry text, not colour alone', () => {
    const s = (state: any, pending = 0) => ({ ...initialStatus, state, pending });
    expect(statusLabel(s('synced'))).toBe('✓ Synced · up to date');
    expect(statusLabel(s('pending', 3))).toBe('● Pending · 3 changes waiting');
    expect(statusLabel(s('pending', 1))).toBe('● Pending · 1 change waiting');
    expect(statusLabel(s('syncing', 3))).toBe('⟳ Syncing · sending 3 changes…');
    expect(statusLabel(s('offline', 0))).toBe('○ Offline · saved on this device');
    expect(statusLabel(s('offline', 3))).toBe('○ Offline · 3 changes saved on this device');
  });
});
