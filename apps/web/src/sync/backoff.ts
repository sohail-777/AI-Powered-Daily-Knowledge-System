import { SYNC_BACKOFF } from '@dks/shared';

/** Exponential backoff with jitter: 1s, 2s, 4s, 8s, 16s, then capped at 30s (each +/-20%). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(SYNC_BACKOFF.maxMs, SYNC_BACKOFF.baseMs * SYNC_BACKOFF.factor ** Math.max(0, attempt - 1));
  const jitter = 1 + (random() * 2 - 1) * SYNC_BACKOFF.jitter;
  return Math.round(Math.min(SYNC_BACKOFF.maxMs, base * jitter));
}
