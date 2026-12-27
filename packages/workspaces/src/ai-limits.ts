/**
 * How many AI requests one member may start (P4 S3, FR-AI-05): a token bucket per member, across all workspaces, in the
 * shared store. When the store fails, each instance keeps the same limit in its own memory until it answers again: a
 * little looser, never open. The limits per workspace and for the platform are in the database (app.ai_reserve) and do
 * not depend on this store.
 */
import type { Logger } from '@platform/logger';
import { type KeyValueStore, createMemoryStore } from '@platform/providers';

const PREFIX = 'dashboard:ai:v1:user:';
const REPORT_EVERY_MS = 60_000;

export interface AiUserLimiter {
  /** 0: go ahead. Otherwise the seconds to wait. */
  take(userId: string, perMinute: number): Promise<number>;
}

/** `store`: null without a configured store (local development); a throw counts as a store that is down. */
export function createAiUserLimiter(store: () => KeyValueStore | null, logger?: Logger): AiUserLimiter {
  const local = createMemoryStore();
  let lastReport = Number.NEGATIVE_INFINITY;
  return {
    async take(userId, perMinute) {
      const key = `${PREFIX}${userId}`;
      const secondsPerToken = 60 / perMinute;
      try {
        return await (store() ?? local).takeToken(key, perMinute, secondsPerToken);
      } catch (error) {
        if (Date.now() - lastReport >= REPORT_EVERY_MS) {
          lastReport = Date.now();
          logger?.error('ai.rate_limit_store_down', error, { fallback: 'instance_memory' });
        }
        return local.takeToken(key, perMinute, secondsPerToken);
      }
    },
  };
}
