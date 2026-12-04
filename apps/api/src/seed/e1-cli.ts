// `pnpm --filter @seduhin/api db:seed:e1`: seed E1 ke DB dev (MIGRATOR_DATABASE_URL + DATABASE_URL role app),
// lalu cetak token perangkat (AUTH_JWT_KEYS yang sama dengan API) untuk ditempel di `/pos/dev-device`.
// Hanya untuk lingkungan dev/test; tidak pernah dijalankan di DB berisi data kafe nyata.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { TokenService, parseKeyring } from '../platform/auth/index.js';
import { systemClock } from '../platform/clock/clock.js';
import { TenantDb } from '../platform/tenancy/with-tenant.js';
import { deviceTokenLines } from './device-tokens.js';
import { E1_TENANTS, e1SeedDevices, seedE1 } from './e1.js';
import { E1_EXTENSIONS } from './extensions.js';

const migratorUrl = process.env.MIGRATOR_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
const jwtKeys = process.env.AUTH_JWT_KEYS;
if (!migratorUrl || !appUrl || !jwtKeys) {
  process.stderr.write(
    'MIGRATOR_DATABASE_URL, DATABASE_URL (role app), dan AUTH_JWT_KEYS (sama dengan API) wajib diisi\n',
  );
  process.exit(2);
}
// Keyring divalidasi sebelum menulis DB: kunci salah = gagal tanpa seed setengah jalan.
const tokens = new TokenService(parseKeyring(jwtKeys), systemClock);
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
  const lines = await deviceTokenLines(tokens, e1SeedDevices());
  process.stdout.write(
    `seed E1 selesai (ekstensi: ${E1_EXTENSIONS.map((e) => e.name).join(', ') || '-'})\n` +
      `${summary.join('\n')}\n` +
      `token perangkat (header \`Authorization: Device <token>\`, data dev):\n${lines.join('\n')}\n`,
  );
} finally {
  await Promise.all([migratorPool.end(), appPool.end()]);
}
