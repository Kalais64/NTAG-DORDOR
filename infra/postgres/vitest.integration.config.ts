import { defineConfig } from 'vitest/config';

// Butuh Docker (Testcontainers). Dijalankan di CI job `integration` dan lokal via
// `pnpm test:integration` bila Docker tersedia.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    allowOnly: false,
    passWithNoTests: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
