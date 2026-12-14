// `pnpm --filter @seduhin/api db:seed:e1`: seed E1 ke DB dev (MIGRATOR_DATABASE_URL + DATABASE_URL role app),
// lalu cetak token perangkat (AUTH_JWT_KEYS yang sama dengan API) untuk ditempel di `/pos/dev-device`.
// Hanya untuk lingkungan dev/test; tidak pernah dijalankan di DB berisi data kafe nyata.
import { TokenService, parseKeyring } from '../platform/auth/index.js';
import { systemClock } from '../platform/clock/clock.js';
import { openDb } from '../platform/db/open-db.js';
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
const migrator = openDb(migratorUrl, 1);
const app = openDb(appUrl, 1);
try {
  await seedE1({
    migrator: migrator.db,
    tenantDb: app.tenantDb,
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
  await Promise.all([migrator.close(), app.close()]);
}
