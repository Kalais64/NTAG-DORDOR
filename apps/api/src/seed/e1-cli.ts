// `pnpm --filter @seduhin/api db:seed:e1`: seed E1 ke DB dev (MIGRATOR_DATABASE_URL + DATABASE_URL role app).
// Hanya untuk lingkungan dev/test; tidak pernah dijalankan di DB berisi data kafe nyata.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { TenantDb } from '../platform/tenancy/with-tenant.js';
import { E1_TENANTS, seedE1 } from './e1.js';
import { E1_EXTENSIONS } from './extensions.js';

const migratorUrl = process.env.MIGRATOR_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!migratorUrl || !appUrl) {
  process.stderr.write('MIGRATOR_DATABASE_URL dan DATABASE_URL (role app) wajib diisi\n');
  process.exit(2);
}
const migratorPool = new pg.Pool({ connectionString: migratorUrl, max: 1 });
const appPool = new pg.Pool({ connectionString: appUrl, max: 1 });
try {
  await seedE1({
    migrator: drizzle({ client: migratorPool }),
    tenantDb: new TenantDb(drizzle({ client: appPool })),
    extensions: E1_EXTENSIONS,
  });
  const summary = Object.entries(E1_TENANTS).map(
    ([k, t]) =>
      `${k} ${t.code}: ${String(t.outlets.length)} outlet, ${String(t.staff.length)} staf, ` +
      `${String(t.devices.length)} perangkat`,
  );
  process.stdout.write(
    `seed E1 selesai (ekstensi: ${E1_EXTENSIONS.map((e) => e.name).join(', ') || '-'})\n` +
      `${summary.join('\n')}\n`,
  );
} finally {
  await Promise.all([migratorPool.end(), appPool.end()]);
}
