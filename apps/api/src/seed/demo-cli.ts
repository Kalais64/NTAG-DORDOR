// `pnpm --filter @seduhin/api db:seed:demo [-- --tenant-code DEMO] [--allow-demo]`:
// Seed kafe demo lengkap (KOTA COFFEE) untuk uji lokal pemilik. Aman diulang (idempoten).
import { parseArgs } from 'node:util';

import { TokenService, parseKeyring } from '../platform/auth/index.js';
import { systemClock } from '../platform/clock/clock.js';
import { openDb } from '../platform/db/open-db.js';
import { DEMO_DEFAULTS, demoPinEnv } from './demo-data.js';
import { seedDemo } from './demo.js';
import { deviceTokenLines } from './device-tokens.js';

const rawArgs = process.argv.slice(2);
const argv = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

let tenantCode: string = DEMO_DEFAULTS.tenantCode;
let allowDemo = false;
try {
  const parsed = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: { 'tenant-code': { type: 'string' }, 'allow-demo': { type: 'boolean' } },
  });
  if (parsed.values['tenant-code'] !== undefined) tenantCode = parsed.values['tenant-code'];
  allowDemo = parsed.values['allow-demo'] === true;
} catch (err) {
  const msg = err instanceof Error ? err.message : 'argumen tidak valid';
  process.stderr.write(`${msg}\npemakaian: demo-cli.js [--tenant-code <KODE>] [--allow-demo]\n`);
  process.exit(2);
}

const migratorUrl = process.env.MIGRATOR_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!migratorUrl || !appUrl) {
  process.stderr.write('MIGRATOR_DATABASE_URL dan DATABASE_URL (role app) wajib diisi\n');
  process.exit(2);
}

const jwtKeys = process.env.AUTH_JWT_KEYS;
const tokens = jwtKeys ? new TokenService(parseKeyring(jwtKeys), systemClock) : undefined;

const migrator = openDb(migratorUrl, 1);
const app = openDb(appUrl, 2);
try {
  const result = await seedDemo({
    migrator: migrator.db,
    appDb: app.db,
    tenantDb: app.tenantDb,
    tenantCode,
    allowDemo,
  });
  const c = result.counts;
  const staffLines = result.staff.map(
    (s) =>
      `  - ${s.name} (${s.role}${s.allOutlets ? ', semua outlet' : ''}): PIN ${s.pinFromEnv ? `(dari env ${demoPinEnv(s.key)})` : s.pin}`,
  );
  const ownerNote = result.ownerTempPassword
    ? `owner backoffice: ${result.ownerEmail} (sandi sementara: ${result.ownerTempPassword})\n`
    : `owner backoffice: ${result.ownerEmail} (akun sudah ada; sandi tidak diubah)\n`;
  const tokenBlock = tokens
    ? `token perangkat (header \`Authorization: Device <token>\`, data demo):\n${(await deviceTokenLines(tokens, [result.device])).join('\n')}\n`
    : `AUTH_JWT_KEYS kosong — token perangkat tidak dicetak (set AUTH_JWT_KEYS lalu ulangi untuk mencetak token).\n`;

  process.stdout.write(
    `seed DEMO selesai — tenant ${result.tenantCode} (${result.tenantCreated ? 'baru' : 'sudah ada'}), ` +
      `outlet ${result.outletCode} (${result.outletCreated ? 'baru' : 'sudah ada'})\n` +
      `katalog: ${String(c.categories)} kategori, ${String(c.products)} produk, ${String(c.variants)} varian, ` +
      `${String(c.modifierGroups)} grup modifier (${String(c.modifierOptions)} opsi, ${String(c.productModifierLinks)} tautan)\n` +
      `staf (${String(c.staff)}, data demo bukan rahasia):\n${staffLines.join('\n')}\n` +
      ownerNote +
      tokenBlock,
  );
} finally {
  await Promise.all([migrator.close(), app.close()]);
}
