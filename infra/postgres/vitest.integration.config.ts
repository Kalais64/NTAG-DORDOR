import { defineConfig } from 'vitest/config';

// Postgres asli lewat testing/test-database.ts: cluster lokal bila TEST_DATABASE_URL terisi
// (`pnpm test:integration:local`), selain itu Testcontainers (CI job `integration`, butuh Docker).
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    allowOnly: false,
    passWithNoTests: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
