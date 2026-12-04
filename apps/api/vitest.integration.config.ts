import { defineConfig } from 'vitest/config';

// Postgres asli lewat @seduhin/infra-postgres/testing: cluster lokal bila TEST_DATABASE_URL terisi
// (`pnpm test:integration:local --filter=@seduhin/api`), selain itu Testcontainers (CI, butuh Docker).
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    allowOnly: false,
    passWithNoTests: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
