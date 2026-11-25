import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { newId } from '@dks/shared';
import { DAY, DEV_A, clean, createOp, push, signup, startHarness, type Account, type Harness } from './helpers';

let h: Harness; let a: Account;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });
beforeEach(async () => { await clean(h.db); a = await signup(h.app); });

describe('auth', () => {
  it('registers, logs in, returns the current user, and rejects wrong passwords with the brief\'s wording', async () => {
    const email = 'login-test@example.test';
    await request(h.app).post('/api/auth/register').send({ email, password: 'longenough1', displayName: 'L' }).expect(201);
    await request(h.app).post('/api/auth/register').send({ email: email.toUpperCase(), password: 'longenough1', displayName: 'L' }).expect(409);
    const ok = await request(h.app).post('/api/auth/login').send({ email, password: 'longenough1' }).expect(200);
    const me = await request(h.app).get('/api/auth/me').set({ authorization: `Bearer ${ok.body.token}` }).expect(200);
    expect(me.body.user.email).toBe(email);
    const bad = await request(h.app).post('/api/auth/login').send({ email, password: 'wrong' }).expect(401);
    expect(bad.body.error.message).toBe('Email or password is incorrect.');
    await request(h.app).post('/api/auth/login').send({ email: 'nobody@example.test', password: 'x' }).expect(401);
  });
  it('rejects missing, malformed and tampered tokens', async () => {
    await request(h.app).get('/api/notes').expect(401);
    await request(h.app).get('/api/notes').set({ authorization: 'Bearer abc' }).expect(401);
    await request(h.app).get('/api/notes').set({ authorization: `Bearer ${a.token.slice(0, -2)}xx` }).expect(401);
  });
  it('unknown routes and bad JSON use the consistent error shape', async () => {
    expect((await request(h.app).get('/api/nope').expect(404)).body.error.code).toBe('NOT_FOUND');
    const r = await request(h.app).post('/api/auth/login').set('content-type', 'application/json').send('{bad').expect(400);
    expect(r.body.error.code).toBe('BAD_JSON');
  });
  it('health endpoint reports db status', async () => {
    expect((await request(h.app).get('/api/health').expect(200)).body.status).toBe('ok');
  });
});

describe('notes and nodes REST', () => {
  it('PUT /notes/:date is idempotent (one page per date) and GET returns the ordered flat tree', async () => {
    const r1 = await request(h.app).put(`/api/notes/${DAY}`).set(a.auth).expect(201);
    const r2 = await request(h.app).put(`/api/notes/${DAY}`).set(a.auth).expect(200);
    expect(r2.body.note.id).toBe(r1.body.note.id);
    expect((await h.db.query('SELECT count(*)::int AS c FROM daily_notes')).rows[0].c).toBe(1);
    await request(h.app).get('/api/notes/2020-01-01').set(a.auth).expect(404);
    await request(h.app).get('/api/notes/not-a-date').set(a.auth).expect(400);
  });

  it('creates, updates and deletes nodes through the same engine', async () => {
    const parent = (await request(h.app).post('/api/nodes').set(a.auth).send({ noteDate: DAY, content: 'ON Labs' }).expect(201)).body.node;
    const c1 = (await request(h.app).post('/api/nodes').set(a.auth).send({ noteDate: DAY, parentId: parent.id, content: 'first', nodeType: 'task' }).expect(201)).body.node;
    const c2 = (await request(h.app).post('/api/nodes').set(a.auth).send({ noteDate: DAY, parentId: parent.id, content: 'second' }).expect(201)).body.node;
    expect(c1.position < c2.position).toBe(true); // appended in order without the caller choosing positions
    const patched = await request(h.app).patch(`/api/nodes/${c1.id}`).set(a.auth).send({ content: 'first (edited)', done: true }).expect(200);
    expect(patched.body.node).toMatchObject({ content: 'first (edited)', done: true });
    const day = await request(h.app).get(`/api/notes/${DAY}`).set(a.auth).expect(200);
    expect(day.body.nodes).toHaveLength(3);
    const kids = await request(h.app).get(`/api/nodes/${parent.id}/children`).set(a.auth).expect(200);
    expect(kids.body.nodes.map((n: { content: string }) => n.content)).toEqual(['first (edited)', 'second']);
    await request(h.app).delete(`/api/nodes/${parent.id}`).set(a.auth).expect(204);
    await request(h.app).get(`/api/nodes/${c2.id}`).set(a.auth).expect(404); // children went with the parent
    expect((await request(h.app).get(`/api/notes/${DAY}`).set(a.auth)).body.nodes).toHaveLength(0);
  });

  it('validates bodies and refuses cross-account access', async () => {
    const bad = await request(h.app).post('/api/nodes').set(a.auth).send({ noteDate: '2026-13-40', nodeType: 'banana' }).expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    const id = newId();
    await push(h.app, a, DEV_A, [createOp(id)]);
    const other = await signup(h.app);
    await request(h.app).get(`/api/nodes/${id}`).set(other.auth).expect(404);
    await request(h.app).patch(`/api/nodes/${id}`).set(other.auth).send({ content: 'hack' }).expect(404);
    await request(h.app).delete(`/api/nodes/${id}`).set(other.auth).expect(404);
  });
});

describe('search and filters run in the database', () => {
  beforeEach(async () => {
    const mk = (content: string, date: string, nodeType: 'text' | 'task' | 'decision' | 'idea', tags: string[] = [], position = 'V') => createOp(newId(), { content, noteDate: date, nodeType, tags, position });
    await push(h.app, a, DEV_A, [
      mk('Select PostgreSQL for storage', '2026-11-05', 'decision', ['Engineering']),
      mk('Finish the database schema', '2026-11-10', 'task', ['Engineering', 'Tasks'], 'V'),
      mk('Database ideas: partition by month', '2026-11-12', 'idea', ['Ideas'], 'V'),
      mk('Buy groceries (100% organic_)', '2026-11-20', 'text', ['Personal'], 'V'),
    ]);
  });
  const search = async (qs: Record<string, string>) => (await request(h.app).get('/api/search').query(qs).set(a.auth).expect(200)).body.hits as Array<{ content: string; noteDate: string }>;

  it('keyword is case-insensitive and matches across all dates, newest page first', async () => {
    expect((await search({ q: 'DATABASE' })).map((h) => h.noteDate)).toEqual(['2026-11-12', '2026-11-10']);
  });
  it('multiple words must all match', async () => {
    expect(await search({ q: 'database schema' })).toHaveLength(1);
  });
  it('filters alone and combined: date range, type, tag', async () => {
    expect(await search({ type: 'decision' })).toHaveLength(1);
    expect(await search({ tag: 'engineering' })).toHaveLength(2);
    expect(await search({ from: '2026-11-10', to: '2026-11-12' })).toHaveLength(2);
    expect(await search({ q: 'database', tag: 'Engineering', type: 'task', from: '2026-11-01', to: '2026-11-30' })).toHaveLength(1);
    expect(await search({ q: 'database', tag: 'Personal' })).toHaveLength(0);
  });
  it('LIKE wildcards in the query are treated literally', async () => {
    expect(await search({ q: '100%' })).toHaveLength(1);
    expect(await search({ q: '_' })).toHaveLength(1);
    expect(await search({ q: '%%' })).toHaveLength(0);
  });
  it('deleted bullets are not searchable', async () => {
    const hit = (await request(h.app).get('/api/search').query({ q: 'groceries' }).set(a.auth)).body.hits[0];
    await request(h.app).delete(`/api/nodes/${hit.nodeId}`).set(a.auth).expect(204);
    expect(await search({ q: 'groceries' })).toHaveLength(0);
  });
  it('has a trigram GIN index backing the substring search', async () => {
    const r = await h.db.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'nodes_content_trgm_idx'");
    expect(r.rows[0].indexdef).toMatch(/USING gin \(content gin_trgm_ops\)/);
  });
  it('lists node types and tags with usage counts', async () => {
    expect((await request(h.app).get('/api/node-types').set(a.auth)).body.nodeTypes).toHaveLength(6);
    const tags = (await request(h.app).get('/api/tags').set(a.auth)).body.tags as Array<{ name: string; uses: number }>;
    expect(tags.find((t) => t.name === 'Engineering')!.uses).toBe(2);
  });
});
