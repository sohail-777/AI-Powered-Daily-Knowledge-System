import type { SearchHit, SearchQuery } from '@dks/shared';
import type { LocalStore } from '../data/store';
import type { RemoteApi } from '../sync/remoteApi';
import { searchLocal } from './localSearch';

export interface SearchResult {
  hits: SearchHit[];
  /** Where the answer came from, shown to the user. */
  source: 'server' | 'device';
}

/**
 * Online and fully synced  -> PostgreSQL (filters run in the database, covers everything).
 * Offline, or changes still waiting -> IndexedDB, so search keeps working and includes not-yet-synced bullets.
 */
export async function runSearch(store: LocalStore, api: RemoteApi, online: boolean, q: Partial<SearchQuery>): Promise<SearchResult> {
  if (online && (await store.pendingCount()) === 0) {
    try {
      return { hits: await api.search(q), source: 'server' };
    } catch {
      /* fall through to the device copy */
    }
  }
  return { hits: searchLocal(await store.liveNodes(), q), source: 'device' };
}
