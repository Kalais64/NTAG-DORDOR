// CLI operator di image API (PLATFORM-004), tanpa endpoint HTTP:
//   node dist/cli.js provision:tenant --code KOPC --name "Kopi C" --owner-email a@b.id --owner-name Citra --note "pilot"
// stdout: satu baris JSON (ProvisionTenantResultSchema); kata sandi sementara hanya di sini, sekali.
// Exit: 0 ok · 1 ditolak (teraudit) · 2 argumen salah · 3 galat teknis (rollback).
// Catatan: Nest belum terpasang di apps/api; komposisi manual di sini (TenantDefaultsPort → adapter core-iam).
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { TenantDefaultsAdapter } from './modules/core-iam/index.js';
import { ProvisionTenant, ProvisionUsageError } from './platform/provisioning/index.js';
import { TenantDb } from './platform/tenancy/index.js';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

const USAGE =
  'pemakaian: cli.js provision:tenant --code <KODE> --name <nama> --owner-email <email> ' +
  '--owner-name <nama> --note <catatan>';
const STRING = { type: 'string' } as const;

/** Pesan galat tanpa parameter query (DrizzleQueryError memuat params, termasuk hash kata sandi). */
function safeMessage(e: unknown): string {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  return cause instanceof Error ? (cause.message.split('\n')[0] ?? '') : 'galat tidak dikenal';
}

export async function runCli(argv: string[], tenantDb: TenantDb, io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== 'provision:tenant') {
    io.err(USAGE);
    return 2;
  }
  let values: Partial<Record<'code' | 'name' | 'owner-email' | 'owner-name' | 'note', string>>;
  try {
    ({ values } = parseArgs({
      args: rest,
      strict: true,
      allowPositionals: false,
      options: {
        code: STRING,
        name: STRING,
        'owner-email': STRING,
        'owner-name': STRING,
        note: STRING,
      },
    }));
  } catch (e) {
    io.err(`${safeMessage(e)}\n${USAGE}`);
    return 2;
  }
  try {
    const result = await new ProvisionTenant(tenantDb, new TenantDefaultsAdapter()).execute({
      code: values.code,
      name: values.name,
      ownerEmail: values['owner-email'],
      ownerName: values['owner-name'],
      note: values.note,
    });
    io.out(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof ProvisionUsageError) {
      io.err(`${e.message}\n${USAGE}`);
      return 2;
    }
    io.err(`provision:tenant gagal, transaksi dibatalkan: ${safeMessage(e)}`);
    return 3;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    process.stderr.write('DATABASE_URL (role app) wajib diisi\n');
    process.exit(2);
  }
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    process.exitCode = await runCli(
      process.argv.slice(2),
      new TenantDb(drizzle({ client: pool })),
      {
        out: (l) => process.stdout.write(`${l}\n`),
        err: (l) => process.stderr.write(`${l}\n`),
      },
    );
  } finally {
    await pool.end();
  }
}
