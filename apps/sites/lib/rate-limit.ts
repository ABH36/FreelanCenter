/**
 * Fixed-window rate limits for the client review forms (P3 S8a). Counters live in Upstash (shared by every
 * instance) under `sites:review:v1:<key>`; without a configured store (local development) they live in the
 * process.
 *
 * P3 S9c (DG-37 (e); approved by the Owner 2026-11-29): when the shared store fails, the limits no longer lapse. Each
 * instance keeps the same limits in its own memory until the store answers again (looser across instances, never
 * open), and the outage is reported: an error log line and a Sentry warning, at most once a minute per instance.
 * Refusing every client while the cache is down would be worse, and the database still caps comments per version
 * (300).
 */
import * as Sentry from '@sentry/nextjs';
import type { Logger } from '@platform/logger';
import { type KeyValueStore, createMemoryStore } from '@platform/providers';
import type { RateLimiter } from './review';

const PREFIX = 'sites:review:v1:';
const ALERT_EVERY_MS = 60_000;

export interface RateLimiterOptions {
  now?: () => number;
  /** Reports that the shared store is down (default: a Sentry warning; a no-op when Sentry is not configured). */
  alert?: (message: string) => void;
}

export function createRateLimiter(
  store: KeyValueStore | null,
  logger: Logger,
  options: RateLimiterOptions = {},
): RateLimiter {
  const local = createMemoryStore();
  const now = options.now ?? Date.now;
  const alert = options.alert ?? ((message: string) => Sentry.captureMessage(message, 'warning'));
  let lastAlert = Number.NEGATIVE_INFINITY;
  const inMemory = async (key: string, limit: number, windowSeconds: number) =>
    (await local.incr(key, windowSeconds)) <= limit;

  return {
    async allow(key, limit, windowSeconds) {
      const k = `${PREFIX}${key}`;
      if (!store) return inMemory(k, limit, windowSeconds);
      try {
        return (await store.incr(k, windowSeconds)) <= limit;
      } catch (error) {
        const at = now();
        if (at - lastAlert >= ALERT_EVERY_MS) {
          lastAlert = at;
          logger.error('sites.review.rate_limit_store_down', {
            error: (error as Error).name,
            fallback: 'instance_memory',
          });
          alert('sites.review.rate_limit_store_down: review limits fall back to instance memory');
        }
        return inMemory(k, limit, windowSeconds);
      }
    },
  };
}
