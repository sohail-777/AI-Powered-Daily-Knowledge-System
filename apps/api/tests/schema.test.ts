import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@dks/shared';
import { clean, signup, startHarness, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });
beforeEach(async () => { await clean(h.db); });

async function note(ws: string, date: string) {
  const id = newId();
  await h.db.query('INSERT INTO daily_notes (id, workspace_id, note_date, version) VALUES ($1,$2,$3,1)', [id, ws, date]);
  return id;
}
const insertNode = (ws: string, noteId: string, over: Record<string, unknown> = {}) => {
  const v = { id: newId(), parent: null, type: 'text', content: 'x', position: 'V', ...over };
  return h.db.query(
    'INSERT INTO nodes (id, workspace_id, daily_note_id, parent_id, node_type, content, position, version) VALUES ($1,$2,$3,$4,$5,$6,$7,1)',
    [v.id, ws, noteId, v.parent, v.type, v.content, v.position],
  );
};

describe('database constraints', () => {
  it('has all nine mandatory entities', async () => {
    const r = await h.db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public'");
    const names = r.rows.map((x) => x.table_name);
    for (const t of ['users', 'workspaces', 'daily_notes', 'nodes', 'node_types', 'tags', 'node_tags', 'ai_jobs', 'ai_outputs', 'sync_operations', 'devices']) expect(names).toContain(t);
  });

  it('allows only one page per workspace and date', async () => {
    const a = await signup(h.app);
    await note(a.workspaceId, '2026-11-24');
    await expect(note(a.workspaceId, '2026-11-24')).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects unknown node types, bad positions and self-parenting', async () => {
    const a = await signup(h.app);
    const n = await note(a.workspaceId, '2026-11-24');
    await expect(insertNode(a.workspaceId, n, { type: 'banana' })).rejects.toMatchObject({ code: '23503' });
    await expect(insertNode(a.workspaceId, n, { position: 'ab0' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertNode(a.workspaceId, n, { position: 'a b' })).rejects.toMatchObject({ code: '23514' });
    const id = newId();
    await expect(h.db.query('INSERT INTO nodes (id, workspace_id, daily_note_id, parent_id, position, version) VALUES ($1,$2,$3,$1,$4,1)', [id, a.workspaceId, n, 'V'])).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps a parent inside the same workspace (composite foreign key)', async () => {
    const a = await signup(h.app);
    const b = await signup(h.app);
    const na = await note(a.workspaceId, '2026-11-24');
    const nb = await note(b.workspaceId, '2026-11-24');
    const parent = newId();
    await insertNode(a.workspaceId, na, { id: parent });
    await expect(insertNode(b.workspaceId, nb, { parent })).rejects.toMatchObject({ code: '23503' });
  });

  it('orders siblings bytewise (COLLATE "C"): uppercase before lowercase', async () => {
    const a = await signup(h.app);
    const n = await note(a.workspaceId, '2026-11-24');
    await insertNode(a.workspaceId, n, { position: 'a', content: 'lower' });
    await insertNode(a.workspaceId, n, { position: 'B', content: 'upper' });
    const r = await h.db.query<{ content: string }>('SELECT content FROM nodes WHERE daily_note_id=$1 ORDER BY position, id', [n]);
    expect(r.rows.map((x) => x.content)).toEqual(['upper', 'lower']);
  });

  it('seeds the six category tags per workspace and tag names are unique case-insensitively', async () => {
    const a = await signup(h.app);
    const r = await h.db.query('SELECT name FROM tags WHERE workspace_id=$1 AND is_category', [a.workspaceId]);
    expect(r.rowCount).toBe(6);
    await expect(h.db.query("INSERT INTO tags (workspace_id, name) VALUES ($1, 'engineering')", [a.workspaceId])).rejects.toMatchObject({ code: '23505' });
  });
});
