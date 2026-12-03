// `pnpm --filter @seduhin/api db:migrate` (MIGRATOR_DATABASE_URL, role migrator).
import { runMigrations } from './migrate.js';

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  process.stderr.write('MIGRATOR_DATABASE_URL wajib diisi\n');
  process.exit(1);
}
await runMigrations(url);
process.stdout.write('migrasi selesai\n');
