import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { loadConfig } from '../../apps/api/src/config';
import { createPool, type Db } from '../../apps/api/src/db/pool';
import { dropAll, migrate } from '../../apps/api/src/db/migrate';
import { createApp } from '../../apps/api/src/http/app';
import { registerUser } from '../../apps/api/src/modules/auth/authService';
import { signToken } from '../../apps/api/src/http/auth';
import { LocalDb } from '../../apps/web/src/data/localDb';
import { LocalStore } from '../../apps/web/src/data/store';
import { RemoteApi } from '../../apps/web/src/sync/remoteApi';
import { SyncEngine } from '../../apps/web/src/sync/syncEngine';

export const TEST_URL = process.env['TEST_DATABASE_URL'] ?? 'postgres://dks:dks@localhost:5432/dks_test';

export interface Stack {
  db: Db;
  url: string;
  config: ReturnType<typeof loadConfig>;
  server: Server;
  newUser(email?: string): Promise<{ token: string; workspaceId: string; userId: string }>;
  close(): Promise<void>;
}

/** The real API (Express + PostgreSQL) on an ephemeral port. Used by the Node-level multi-device tests and the demo. */
export async function startStack(opts: { reset?: boolean } = {}): Promise<Stack> {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_URL, JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret', BCRYPT_ROUNDS: '4', AI_TIMEOUT_MS: '1500' });
  const db = createPool(TEST_URL);
  if (opts.reset !== false) await dropAll(db);
  await migrate(db);
  const { app } = createApp({ db, config, silent: true });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let n = 0;
  return {
    db, url, config, server,
    async newUser(email = `u${++n}-${Date.now()}@example.test`) {
      const u = await registerUser(db, 4, { email, password: 'long-enough-pw', displayName: 'E2E' });
      return { token: signToken(config.jwtSecret, u), workspaceId: u.workspaceId, userId: u.userId };
    },
    async close() { await new Promise((r) => server.close(r)); await db.end(); },
  };
}

export interface Device {
  name: string;
  store: LocalStore;
  engine: SyncEngine;
  api: RemoteApi;
  factory: IDBFactory;
  /** Network switch: while false every request fails like a dropped connection. */
  net: { online: boolean };
  /** Simulates closing the browser and reopening the app: same IndexedDB, fresh in-memory objects. */
  restart(): Promise<Device>;
  stop(): void;
}

let dev = 0;
/** A "browser": its own IndexedDB (fake-indexeddb), local store, remote API client and sync engine. */
export async function makeDevice(stack: Stack, acct: { token: string; workspaceId: string }, opts: { name?: string; factory?: IDBFactory; dbName?: string; clock?: () => number } = {}): Promise<Device> {
  const name = opts.name ?? `device-${++dev}`;
  const factory = opts.factory ?? new IDBFactory();
  const dbName = opts.dbName ?? 'dks-local';
  const localDb = new LocalDb(dbName, { indexedDB: factory, IDBKeyRange });
  let tick = 0;
  const store = new LocalStore(localDb, opts.clock ?? (() => Date.now() + ++tick)); // strictly increasing clock per device
  await store.setWorkspace(acct.workspaceId);
  const net = { online: true };
  const fetchImpl: typeof fetch = async (input, init) => {
    if (!net.online) throw new TypeError('network down');
    return fetch(input, init);
  };
  const api = new RemoteApi({ baseUrl: stack.url, getToken: () => acct.token, deviceId: () => store.deviceId(), fetchImpl });
  const engine = new SyncEngine(store, api, { pollMs: 0, isOnline: () => net.online, random: () => 0.5 });
  const self: Device = {
    name, store, engine, api, factory, net,
    async restart() {
      engine.stop();
      localDb.close();
      return makeDevice(stack, acct, { name, factory, dbName, ...(opts.clock ? { clock: opts.clock } : {}) });
    },
    stop: () => { engine.stop(); localDb.close(); },
  };
  return self;
}

/** Visible state of a device for one day: indented text, in display order. */
export async function snapshot(d: Device, date: string): Promise<string[]> {
  const { visibleRows } = await import('../../apps/web/src/domain/outline');
  return visibleRows(await d.store.dayNodes(date)).map((r) => `${'  '.repeat(r.depth)}${r.node.content}${r.node.done ? ' [done]' : ''}${r.node.nodeType !== 'text' ? ` <${r.node.nodeType}>` : ''}`);
}
