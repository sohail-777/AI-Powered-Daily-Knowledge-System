import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { newId } from '@dks/shared';
import { LocalDb } from '../src/data/localDb';
import { LocalStore } from '../src/data/store';

let n = 0;
/** A fresh, isolated IndexedDB per call (each "device" gets its own factory). */
export function makeDevice(opts: { factory?: IDBFactory; name?: string; ws?: string; now?: () => number } = {}) {
  const factory = opts.factory ?? new IDBFactory();
  const open = () => new LocalDb(opts.name ?? `test-${++n}`, { indexedDB: factory, IDBKeyRange });
  const db = open();
  const store = new LocalStore(db, opts.now);
  return { factory, db, store, ws: opts.ws ?? newId(), reopen: () => { db.close(); const d2 = new LocalDb(db.name, { indexedDB: factory, IDBKeyRange }); return { db: d2, store: new LocalStore(d2, opts.now) }; } };
}

export async function signedInDevice(opts: Parameters<typeof makeDevice>[0] = {}) {
  const d = makeDevice(opts);
  await d.store.setWorkspace(d.ws);
  return d;
}
export const DAY = '2026-11-24';
export const dayContents = async (store: LocalStore, date = DAY) => (await store.dayNodes(date)).map((x) => x.content);
