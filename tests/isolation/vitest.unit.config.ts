import { defineConfig } from 'vitest/config';

// Unit tests of the mutation check's own rules (DG-58): no database. The suite itself runs with vitest.config.ts.
export default defineConfig({ test: { include: ['scripts/**/*.unit.test.ts'] } });
