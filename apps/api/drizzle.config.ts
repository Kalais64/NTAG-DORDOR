import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @seduhin/api db:generate` menghasilkan SQL dari schema Drizzle di modul pemiliknya.
// RLS, FORCE, policy, dan GRANT ditulis tangan di migrasi custom (`drizzle-kit generate --custom`).
// Migrasi diterapkan oleh src/platform/db/migrate.ts sebagai role `migrator`.
export default defineConfig({
  dialect: 'postgresql',
  out: './drizzle',
  schema: ['./src/platform/*/schema.ts', './src/modules/*/infra/schema.ts'],
  schemaFilter: ['platform', 'iam', 'device', 'catalog', 'pos', 'shift'],
});
