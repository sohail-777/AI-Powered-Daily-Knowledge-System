import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { newId, type AIProvider, type StructuredExtraction } from '@dks/shared';
import { MockProvider } from '../src/modules/ai/providers/mock';
import { OpenAICompatibleProvider } from '../src/modules/ai/providers/openaiCompatible';
import { DAY, DEV_A, clean, createOp, pull, push, signup, startHarness, type Account, type Harness } from './helpers';

const SAMPLE = 'Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs.';

/** A provider whose behaviour each test controls, and which counts its calls. */
class ScriptedProvider implements AIProvider {
  readonly name = 'scripted';
  calls = 0;
  mode: 'ok' | 'hang' | 'throw' | 'garbage' = 'ok';
  async summarize(): Promise<string> { return this.run('A short summary.', ''); }
  async extractStructuredData(): Promise<StructuredExtraction> { return this.run({ tasks: [], decisions: [], followUps: [] }, { tasks: [{ title: 'x' }] } as never); }
  async classify(): Promise<string[]> { return this.run(['Engineering'], ['Astrology']); }
  private async run<T>(ok: T, garbage: unknown): Promise<T> {
    this.calls++;
    if (this.mode === 'hang') return new Promise<T>(() => undefined);
    if (this.mode === 'throw') throw new Error('provider exploded');
    return (this.mode === 'garbage' ? garbage : ok) as T;
  }
}

describe('mock provider (default)', () => {
  let h: Harness; let a: Account;
  beforeAll(async () => { h = await startHarness(); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => { await clean(h.db); a = await signup(h.app); });

  const call = (path: string, input = SAMPLE, headers: Record<string, string> = {}) =>
    request(h.app).post(`/api/ai/${path}`).set(a.auth).set(headers).send({ noteDate: DAY, input });

  it('extracts the task, owner Rahul and due Friday from the brief\'s sample input, validated against the schema', async () => {
    const res = await call('extract').expect(200);
    const out = res.body.output.output as StructuredExtraction;
    expect(out.tasks.find((t) => t.owner === 'Rahul')?.title).toMatch(/backend APIs/i);
    const schema = out.tasks.find((t) => /database schema/i.test(t.title))!;
    expect(schema.due).toBe('Friday');
    expect(schema.dueDate).toBe('2026-11-27'); // 2026-11-24 is a Tuesday
  });

  it('summarises, and tags only from the fixed categories', async () => {
    const s = await call('summarize').expect(200);
    expect(s.body.output.output.summary.length).toBeGreaterThan(10);
    const t = await call('tags').expect(200);
    expect(t.body.output.output.tags).toEqual(expect.arrayContaining(['Engineering', 'Tasks']));
    for (const tag of t.body.output.output.tags) expect(['Product', 'Engineering', 'Meeting', 'Ideas', 'Tasks', 'Personal']).toContain(tag);
  });

  it('extracts decisions and follow-ups', async () => {
    const out = (await call('extract', 'We decided to go with PostgreSQL. Follow up with support next week. Priya will draft the checklist by Monday.').expect(200)).body.output.output as StructuredExtraction;
    expect(out.decisions[0]!.text).toMatch(/PostgreSQL/);
    expect(out.followUps).toHaveLength(1);
    expect(out.tasks[0]).toMatchObject({ owner: 'Priya', due: 'Monday' });
  });

  it('NEVER changes the user\'s notes: a call writes only ai_jobs/ai_outputs', async () => {
    await push(h.app, a, DEV_A, [createOp(newId(), { content: SAMPLE })]);
    const before = await h.db.query('SELECT id, content, version FROM nodes ORDER BY id');
    const nt = await h.db.query('SELECT count(*)::int AS c FROM node_tags');
    await call('extract').expect(200); await call('summarize').expect(200); await call('tags').expect(200);
    expect((await h.db.query('SELECT id, content, version FROM nodes ORDER BY id')).rows).toEqual(before.rows);
    expect((await h.db.query('SELECT count(*)::int AS c FROM node_tags')).rows).toEqual(nt.rows);
    expect((await h.db.query('SELECT count(*)::int AS c FROM ai_outputs')).rows[0].c).toBe(3);
  });

  it('stores input, provider and output (provenance) and applying links nodes and tags to the output', async () => {
    const out = (await call('extract').expect(200)).body.output;
    const job = (await h.db.query('SELECT provider, input_text, status FROM ai_jobs WHERE id=$1', [out.jobId])).rows[0];
    expect(job).toMatchObject({ provider: 'mock', input_text: SAMPLE, status: 'succeeded' });
    expect(out.appliedAt).toBeNull();

    // "Apply selected" = normal sync ops that carry aiOutputId
    const nodeId = newId();
    await push(h.app, a, DEV_A, [createOp(nodeId, { content: 'Handle backend APIs', nodeType: 'task', aiOutputId: out.id })]);
    const n = await h.db.query('SELECT source_ai_output_id FROM nodes WHERE id=$1', [nodeId]);
    expect(n.rows[0].source_ai_output_id).toBe(out.id);
    expect((await h.db.query('SELECT applied_at FROM ai_outputs WHERE id=$1', [out.id])).rows[0].applied_at).not.toBeNull();
    expect((await pull(h.app, a, DEV_A)).nodes[0]!.aiOutputId).toBe(out.id);

    // AI tags carry provenance too
    const tagOut = (await call('tags').expect(200)).body.output;
    await push(h.app, a, DEV_A, [{ opId: newId(), type: 'node.update', nodeId, ts: 99_999, baseVersion: 0, patch: { tags: ['Engineering'], tagsAiOutputId: tagOut.id } }]);
    const nt = await h.db.query("SELECT source, ai_output_id FROM node_tags WHERE node_id=$1", [nodeId]);
    expect(nt.rows[0]).toEqual({ source: 'ai', ai_output_id: tagOut.id });
  });

  it('de-duplicates identical input: the second call is served from storage', async () => {
    const first = (await call('summarize').expect(200)).body.output;
    const second = (await call('summarize').expect(200)).body.output;
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.id).toBe(first.id);
    expect((await h.db.query('SELECT count(*)::int AS c FROM ai_jobs')).rows[0].c).toBe(1);
  });

  it('lists the latest output per kind for a page (so proposals survive a refresh)', async () => {
    await call('extract').expect(200); await call('tags').expect(200);
    const r = await request(h.app).get('/api/ai/outputs').query({ noteDate: DAY }).set(a.auth).expect(200);
    expect(r.body.outputs.map((o: { kind: string }) => o.kind).sort()).toEqual(['classify', 'extract']);
  });

  it('simulated provider failure and invalid output return retryable errors; notes stay usable', async () => {
    const err = await call('extract', SAMPLE, { 'x-mock-fault': 'error' }).expect(502);
    expect(err.body.error).toMatchObject({ code: 'AI_PROVIDER_ERROR', details: { retryable: true } });
    const bad = await call('tags', SAMPLE, { 'x-mock-fault': 'invalid' }).expect(502);
    expect(bad.body.error.code).toBe('AI_INVALID_OUTPUT');
    expect((await h.db.query('SELECT count(*)::int AS c FROM ai_outputs')).rows[0].c).toBe(0); // rejected output is not saved
    expect((await h.db.query("SELECT status FROM ai_jobs ORDER BY created_at")).rows.map((r) => r.status)).toEqual(['failed', 'invalid_output']);
    await call('extract').expect(200); // and a retry works
  });

  it('exposes provider info without any key', async () => {
    const r = await request(h.app).get('/api/ai/config').set(a.auth).expect(200);
    expect(r.body).toMatchObject({ provider: 'mock', faultInjection: true });
    expect(JSON.stringify(r.body)).not.toMatch(/key/i);
  });

  it('requires authentication and validates input', async () => {
    await request(h.app).post('/api/ai/summarize').send({ noteDate: DAY, input: 'x' }).expect(401);
    const r = await request(h.app).post('/api/ai/summarize').set(a.auth).send({ noteDate: 'nope', input: '' }).expect(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('failure handling with a scripted provider', () => {
  let h: Harness; let a: Account; const p = new ScriptedProvider();
  beforeAll(async () => { h = await startHarness({ provider: p, aiTimeoutMs: 150 }); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => { await clean(h.db); a = await signup(h.app); p.calls = 0; p.mode = 'ok'; });
  const call = (path: string, input = 'some note') => request(h.app).post(`/api/ai/${path}`).set(a.auth).send({ noteDate: DAY, input });

  it('provider timeout -> 504 AI_TIMEOUT, job marked timeout, nothing stored', async () => {
    p.mode = 'hang';
    const t0 = Date.now();
    const r = await call('summarize').expect(504);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.body.error).toMatchObject({ code: 'AI_TIMEOUT', details: { retryable: true } });
    expect((await h.db.query('SELECT status FROM ai_jobs')).rows[0].status).toBe('timeout');
    expect((await h.db.query('SELECT count(*)::int AS c FROM ai_outputs')).rows[0].c).toBe(0);
  });

  it('a timed-out request can be retried successfully', async () => {
    p.mode = 'hang'; await call('summarize').expect(504);
    p.mode = 'ok'; await call('summarize').expect(200);
  });

  it('provider throws -> 502 AI_PROVIDER_ERROR', async () => {
    p.mode = 'throw';
    expect((await call('extract').expect(502)).body.error.code).toBe('AI_PROVIDER_ERROR');
  });

  it('schema violations are rejected for every kind and never stored', async () => {
    p.mode = 'garbage';
    for (const k of ['summarize', 'extract', 'tags']) {
      const r = await call(k).expect(502);
      expect(r.body.error.code).toBe('AI_INVALID_OUTPUT');
    }
    expect((await h.db.query('SELECT count(*)::int AS c FROM ai_outputs')).rows[0].c).toBe(0);
  });

  it('concurrent identical requests share one provider call', async () => {
    const [x, y] = await Promise.all([call('summarize'), call('summarize')]);
    expect(x.status).toBe(200); expect(y.status).toBe(200);
    expect(p.calls).toBe(1);
  });
});

describe('OpenAI-compatible provider (against a local fake server)', () => {
  let server: http.Server; let url = ''; let behaviour: 'ok' | 'badjson' | 'http500' | 'hang' | 'wrongshape' = 'ok'; let seenAuth = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seenAuth = String(req.headers.authorization);
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (behaviour === 'hang') return;
        if (behaviour === 'http500') { res.statusCode = 500; return void res.end('boom'); }
        const sys = JSON.parse(body).messages[0].content as string;
        let content = 'A plain summary.';
        if (behaviour === 'badjson') content = 'not json at all';
        else if (sys.includes('"tasks"')) content = JSON.stringify(behaviour === 'wrongshape' ? { tasks: 'x' } : { tasks: [{ title: 'Ship it', owner: 'Rahul', due: 'Friday' }], decisions: [], followUps: [] });
        else if (sys.includes('"tags"')) content = JSON.stringify({ tags: behaviour === 'wrongshape' ? ['Cooking'] : ['Engineering'] });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  let h: Harness; let a: Account;
  beforeAll(async () => { h = await startHarness({ provider: new OpenAICompatibleProvider({ apiKey: 'sk-test-secret', baseUrl: url, model: 'm' }), aiTimeoutMs: 300 }); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => { await clean(h.db); a = await signup(h.app); behaviour = 'ok'; });
  const call = (path: string, input = `note ${Math.random()}`) => request(h.app).post(`/api/ai/${path}`).set(a.auth).send({ noteDate: DAY, input });

  it('works for all three operations and sends the key only server-side', async () => {
    expect((await call('summarize').expect(200)).body.output.output.summary).toBe('A plain summary.');
    expect((await call('extract').expect(200)).body.output.output.tasks[0]).toMatchObject({ owner: 'Rahul' });
    expect((await call('tags').expect(200)).body.output.output.tags).toEqual(['Engineering']);
    expect(seenAuth).toBe('Bearer sk-test-secret');
    const stored = JSON.stringify((await h.db.query('SELECT * FROM ai_jobs')).rows);
    expect(stored).not.toContain('sk-test-secret');
  });

  it('non-JSON, wrong shape, HTTP 500 and hanging provider are all handled', async () => {
    behaviour = 'badjson'; expect((await call('extract').expect(502)).body.error.code).toBe('AI_PROVIDER_ERROR');
    behaviour = 'wrongshape'; expect((await call('extract').expect(502)).body.error.code).toBe('AI_INVALID_OUTPUT');
    behaviour = 'wrongshape'; expect((await call('tags').expect(502)).body.error.code).toBe('AI_INVALID_OUTPUT');
    behaviour = 'http500'; expect((await call('summarize').expect(502)).body.error.code).toBe('AI_PROVIDER_ERROR');
    behaviour = 'hang'; expect((await call('summarize').expect(504)).body.error.code).toBe('AI_TIMEOUT');
  });
});

describe('MockProvider heuristics', () => {
  const m = new MockProvider();
  it('summary of a short note is the note; long notes are condensed', async () => {
    expect(await m.summarize('Just one line.')).toBe('Just one line.');
    const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} about things.`).join(' ') + ' We decided to ship on Monday.';
    const s = await m.summarize(long);
    expect(s.length).toBeLessThan(long.length);
    expect(s).toMatch(/decided to ship/);
  });
  it('does not treat pronouns as owners', async () => {
    const out = await m.extractStructuredData('We will review the plan. The team will ship it.');
    expect(out.tasks.every((t) => t.owner === null)).toBe(true);
  });
  it('returns nothing for text without actionable content', async () => {
    expect(await m.extractStructuredData('Sunny day, nice walk.')).toEqual({ tasks: [], decisions: [], followUps: [] });
    expect(await m.classify('lorem ipsum')).toEqual([]);
  });
});
