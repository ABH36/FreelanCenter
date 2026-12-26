import { defineConfig } from 'vitest/config';

// PAID: calls the Anthropic API. Never part of `pnpm test`. No retry: a retry would spend twice.
export default defineConfig({
  test: { include: ['live/**/*.live.ts'], testTimeout: 600_000, retry: 0, disableConsoleIntercept: true },
});
