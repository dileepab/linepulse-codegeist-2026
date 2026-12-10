import { defineConfig } from 'vitest/config';

// Separate from `npm test` so the 79-spec unit suite stays fast.
// Run with `npm run benchmark`.
export default defineConfig({
  test: {
    include: ['benchmarks/**/*.test.ts'],
    environment: 'node',
    testTimeout: 300000,
  },
});
