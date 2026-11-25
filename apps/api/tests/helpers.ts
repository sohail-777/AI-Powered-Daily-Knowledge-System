import request from 'supertest';
import type { Express } from 'express';
import { newId, keyBetween, type AIProvider, type SyncOp, type PushResponse, type PullResponse } from '@dks/shared';
import { loadConfig, type Config } from '../src/config';
import { createPool, type Db } from '../src/db/pool';
import { dropAll, migrate } from '../src/db/migrate';
import { createApp } from '../src/http/app';
import type { AIService } from '../src/modules/ai/aiService';

export const TEST_URL = process.env['TEST_DATABASE_URL'] ?? 'postgres://dks:dks@localhost:5432/dks_test';
export const DEV_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const DEV_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const DAY = '2026-11-24';

export interface Harness {
  db: Db;
  app: Express;
  ai: AIService;
  config: Config;
  close(): Promise<void>;
}

export async function startHarness(opts: { provider?: AIProvider; aiTimeoutMs?: number } = {}): Promise<Harness> {
  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: TEST_URL, JWT_SECRET: 'test-secret-test-secret-test-secret', BCRYPT_ROUNDS: '4',
    AI_TIMEOUT_MS: String(opts.aiTimeoutMs ?? 2000),
  });
  const db = createPool(TEST_URL);
  await dropAll(db);
  await migrate(db);
  const { app, ai } = createApp({ db, config, silent: true, ...(opts.provider ? { provider: opts.provider } : {}) });
  return { db, app, ai, config, close: () => db.end() };
}

export async function clean(db: Db): Promise<void> {
  await db.query('TRUNCATE users CASCADE');
}

export interface Account {
  token: string;
  userId: string;
  workspaceId: string;
  auth: { authorization: string };
}

let counter = 0;
export async function signup(app: Express, email = `user${++counter}-${Date.now()}@example.test`): Promise<Account> {
  const res = await request(app).post('/api/auth/register').send({ email, password: 'correct-horse-battery', displayName: 'Tester' }).expect(201);
  return { token: res.body.token, userId: res.body.user.userId, workspaceId: res.body.user.workspaceId, auth: { authorization: `Bearer ${res.body.token}` } };
}

let ts = 1_000;
export const nextTs = () => ++ts;

export function createOp(nodeId: string, over: Partial<Extract<SyncOp, { type: 'node.create' }>['node']> = {}, opId = newId()): SyncOp {
  return {
    opId, type: 'node.create', nodeId, ts: nextTs(),
    node: { noteDate: DAY, parentId: null, position: keyBetween(null, null), nodeType: 'text', content: 'hello', done: false, collapsed: false, tags: [], linkTargetId: null, aiOutputId: null, ...over },
  };
}
export const updateOp = (nodeId: string, patch: Extract<SyncOp, { type: 'node.update' }>['patch'], baseVersion = 0, opId = newId(), at = nextTs()): SyncOp =>
  ({ opId, type: 'node.update', nodeId, ts: at, baseVersion, patch });
export const deleteOp = (nodeId: string, baseVersion = 0, opId = newId()): SyncOp => ({ opId, type: 'node.delete', nodeId, ts: nextTs(), baseVersion });

export async function push(app: Express, acct: Account, deviceId: string, ops: SyncOp[]): Promise<PushResponse> {
  const res = await request(app).post('/api/sync/push').set(acct.auth).send({ deviceId, ops }).expect(200);
  return res.body;
}
export async function pull(app: Express, acct: Account, deviceId: string, cursor = 0, limit = 200): Promise<PullResponse> {
  const res = await request(app).get('/api/sync/pull').query({ deviceId, cursor, limit }).set(acct.auth).expect(200);
  return res.body;
}
