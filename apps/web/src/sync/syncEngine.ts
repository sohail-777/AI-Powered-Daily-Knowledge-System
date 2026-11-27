import { LIMITS, SYNC_POLL_INTERVAL_MS } from '@dks/shared';
import type { LocalStore } from '../data/store';
import { ApiError, NetworkError, type RemoteApi } from './remoteApi';
import { backoffDelay } from './backoff';
import { deriveState, initialStatus, type SyncStatus } from './syncStatus';

export interface EngineOptions {
  /** Poll for other devices' changes while online and idle. 0 disables. */
  pollMs?: number;
  /** Debounce after a local change before pushing. */
  pushDebounceMs?: number;
  random?: () => number;
  /** Environment hooks (browser by default, replaceable in tests). */
  isOnline?: () => boolean;
  now?: () => number;
}

const NOOP = () => undefined;

/**
 * Background sync. Local writes never wait for it.
 *
 *   push:  claim oldest queued ops -> POST /sync/push (idempotent by op id) -> remove acknowledged ops.
 *          On any failure the ops go back to the queue UNCHANGED (same op ids), and a retry is scheduled with backoff.
 *   pull:  GET /sync/pull?cursor=N repeatedly until hasMore=false; each page is applied atomically with the new cursor.
 *   when:  on start, on `online`, on tab focus, after local changes (debounced), every pollMs, and on "Sync now".
 */
export class SyncEngine {
  private status: SyncStatus = { ...initialStatus };
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private rerun = false;
  private attempts = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private forcedOffline = false;
  private cleanup: Array<() => void> = [];
  private started = false;
  /** Called when the server says the token is no longer valid. */
  onUnauthorized: () => void = NOOP;

  constructor(private readonly store: LocalStore, private readonly api: RemoteApi, private readonly opts: EngineOptions = {}) {}

  /* ------------------------------------------------------------------ status (useSyncExternalStore-compatible) */
  getStatus = (): SyncStatus => this.status;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<SyncStatus> & { syncing?: boolean }): void {
    const { syncing = false, ...rest } = patch;
    const merged = { ...this.status, ...rest };
    if (this.forcedOffline) merged.online = false; // a sync that was already in flight must not report "online" after the switch
    this.status = { ...merged, state: deriveState({ online: merged.online, pending: merged.pending, error: merged.error, syncing }) };
    this.listeners.forEach((l) => l());
  }
  private async refreshPending(): Promise<void> {
    const pending = await this.store.pendingCount();
    if (pending !== this.status.pending) this.set({ pending, syncing: this.status.state === 'syncing' });
  }

  isForcedOffline = (): boolean => this.forcedOffline;
  private browserOnline = () => (this.opts.isOnline ? this.opts.isOnline() : typeof navigator === 'undefined' || navigator.onLine);

  /** Demo toggle: behave exactly as if the network were gone. Turning it off syncs immediately. */
  setSimulatedOffline(v: boolean): void {
    this.forcedOffline = v;
    this.set({ simulatedOffline: v, online: !v && this.browserOnline(), error: null, nextRetryAt: null });
    if (!v) void this.syncNow();
  }

  /* ------------------------------------------------------------------ lifecycle */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.store.releaseSending(); // crash / refresh while a push was in flight: those ops go back in the queue
    this.set({ online: this.browserOnline(), pending: await this.store.pendingCount() });

    if (typeof window !== 'undefined') {
      const onOnline = () => { this.set({ online: !this.forcedOffline, error: null }); void this.syncNow(); };
      const onOffline = () => this.set({ online: false });
      const onVisible = () => { if (document.visibilityState === 'visible') void this.syncNow(); };
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      document.addEventListener('visibilitychange', onVisible);
      this.cleanup.push(() => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); document.removeEventListener('visibilitychange', onVisible); });
    }
    const poll = this.opts.pollMs ?? SYNC_POLL_INTERVAL_MS;
    if (poll > 0) this.pollTimer = setInterval(() => { if (this.status.online && !this.status.error) void this.syncNow(); }, poll);
    void this.syncNow();
  }

  stop(): void {
    this.started = false;
    clearTimeout(this.retryTimer);
    clearTimeout(this.pushTimer);
    clearInterval(this.pollTimer);
    this.cleanup.forEach((f) => f());
    this.cleanup = [];
  }

  /** Call after every local write: updates the pending count at once and pushes shortly after (debounced). */
  notifyLocalChange(): void {
    void this.refreshPending();
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => void this.syncNow(), this.opts.pushDebounceMs ?? 800);
  }

  /** Run one sync cycle (push then pull). Concurrent calls share the run; a call during a run schedules one more. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.rerun = false;
          await this.cycle();
        } while (this.rerun);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /* ------------------------------------------------------------------ one cycle */
  private async cycle(): Promise<void> {
    if (this.forcedOffline || !this.browserOnline()) {
      this.set({ online: false, pending: await this.store.pendingCount() });
      return;
    }
    clearTimeout(this.retryTimer);
    this.set({ online: true, syncing: true, pending: await this.store.pendingCount(), error: null, nextRetryAt: null });
    try {
      await this.push();
      await this.pull();
      this.attempts = 0;
      this.set({ online: true, pending: await this.store.pendingCount(), lastSyncAt: (this.opts.now ?? Date.now)(), error: null, nextRetryAt: null });
    } catch (err) {
      await this.store.releaseSending();
      const pending = await this.store.pendingCount();
      if (err instanceof NetworkError) {
        // Not a server fault: we are simply offline. Wait for the `online` event (or the poll) instead of hammering.
        this.set({ online: false, pending });
        this.scheduleRetry(true);
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        this.set({ online: true, pending, error: 'Your session expired. Sign in again to keep syncing.' });
        this.onUnauthorized();
        return;
      }
      this.attempts += 1;
      const delay = backoffDelay(this.attempts, this.opts.random);
      this.set({ online: true, pending, error: err instanceof ApiError ? `${err.message}` : 'Sync failed unexpectedly', nextRetryAt: (this.opts.now ?? Date.now)() + delay });
      this.scheduleRetry(false, delay);
    }
  }

  private scheduleRetry(network: boolean, delay = backoffDelay(Math.max(1, this.attempts), this.opts.random)): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.syncNow(), network ? Math.max(delay, 5_000) : delay);
  }

  private async push(): Promise<void> {
    for (;;) {
      const batch = await this.store.claimBatch(LIMITS.pushBatchMax);
      if (batch.length === 0) return;
      const res = await this.api.push(batch.map((r) => r.op));
      const byId = new Map(batch.map((r) => [r.op.opId, r]));
      for (const r of res.results) {
        if (r.status === 'rejected') {
          // Permanently invalid on the server (e.g. page mismatch). Never retry; tell the user and keep their text recoverable.
          const row = byId.get(r.opId);
          const op = row?.op;
          const text = op?.type === 'node.create' ? op.node.content : op?.type === 'node.update' ? op.patch.content : undefined;
          await this.store.addLocalConflict({ kind: 'rejected', nodeId: row?.nodeId ?? '', noteDate: op?.type === 'node.create' ? op.node.noteDate : null, field: r.reason ?? null, yourValue: text !== undefined ? { content: text } : null, currentValue: null });
        }
      }
      // Bullets the server refused to create (or could not find) must not linger on this device only.
      const discard = new Set<string>();
      for (const r of res.results) {
        const op = byId.get(r.opId)?.op;
        if (!op) continue;
        const refusedCreate = op.type === 'node.create' && (r.status === 'rejected' || (r.status === 'conflict' && r.reason === 'parent_deleted'));
        const unknownTarget = op.type === 'node.update' && r.status === 'rejected' && r.reason === 'node_not_found';
        if (refusedCreate || unknownTarget) discard.add(op.nodeId);
      }
      if (discard.size) await this.store.discardUnsynced([...discard]);
      await this.store.ackOps(res.results.map((r) => r.opId));
      await this.refreshPending();
    }
  }

  private async pull(): Promise<void> {
    for (;;) {
      const res = await this.api.pull(await this.store.cursor());
      await this.store.applyPull(res);
      if (!res.hasMore) return;
    }
  }
}
