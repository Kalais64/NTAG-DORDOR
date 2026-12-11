// CLI operator di image API (PLATFORM-004, CORE_IAM-004), tanpa endpoint HTTP:
//   node dist/cli.js provision:tenant --code KOPC --name "Kopi C" --owner-email a@b.id --owner-name Citra --note "pilot"
//   node dist/cli.js roles:sync --tenant-code KOPC --note "rilis izin baru"
//   node dist/cli.js outlet:create --tenant-code KOPC --code SNP --name "Kopi C Senopati" [--timezone Asia/Jakarta]
//     [--day-cutoff 04:00] [--npwpd …] [--receipt-header …] [--receipt-footer …] --note "onboarding"
//   node dist/cli.js module:enable|module:disable --tenant-code KOPC --outlet-code SNP --module MOD_KDS --note "…"
//   node dist/cli.js module:list --tenant-code KOPC [--outlet-code SNP]
//   node dist/cli.js account:reset-password --tenant-code KOPC --email owner@contoh.id --note "…" [--multi-tenant-ack]
// stdout: satu baris JSON (skema hasil di @seduhin/contracts); kata sandi sementara hanya di sini, sekali.
// Exit: 0 ok · 1 ditolak (teraudit) · 2 argumen salah · 3 galat teknis (rollback).
// Catatan: Nest belum terpasang di apps/api; komposisi manual di sini (port platform → adapter core-iam).
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import {
  OutletCreatorAdapter,
  OutletLookupAdapter,
  RoleDefaultsSyncAdapter,
  SessionRevokerAdapter,
  TenantDefaultsAdapter,
} from './modules/core-iam/index.js';
import { permissionRegistry } from './permission-registry.js';
import { AccountAuth } from './platform/account/account-auth.js';
import {
  CreateOutlet,
  ListOutletModules,
  ProvisionTenant,
  ProvisionUsageError,
  ResetAccountPassword,
  SyncTenantRoles,
  TenantCodeResolver,
  ToggleOutletModule,
} from './platform/provisioning/index.js';
import { TenantDb } from './platform/tenancy/index.js';
import type { Db } from './platform/tenancy/index.js';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

/** `db` = pool `app` tanpa konteks, hanya untuk resolver kode tenant (satu statement autocommit, CORE_IAM-004). */
export interface CliDeps {
  tenantDb: TenantDb;
  db: Db;
}

const STRING = { type: 'string' } as const;
const FLAG = { type: 'boolean' } as const;
const COMMANDS = {
  'provision:tenant': {
    usage: '--code <KODE> --name <nama> --owner-email <email> --owner-name <nama> --note <catatan>',
    options: ['code', 'name', 'owner-email', 'owner-name', 'note'],
  },
  'outlet:create': {
    usage:
      '--tenant-code <KODE> --code <KODE> --name <nama> [--timezone <zona>] [--day-cutoff HH:MM] ' +
      '[--npwpd <n>] [--receipt-header <teks>] [--receipt-footer <teks>] --note <catatan>',
    options: [
      'tenant-code',
      'code',
      'name',
      'timezone',
      'day-cutoff',
      'npwpd',
      'receipt-header',
      'receipt-footer',
      'note',
    ],
  },
  // CORE_IAM-002: terapkan izin bawaan registry yang belum pernah diterapkan (setelah rilis menambah izin).
  'roles:sync': {
    usage: '--tenant-code <KODE> --note <catatan>',
    options: ['tenant-code', 'note'],
  },
  // PLATFORM-010: aktif/nonaktif modul opsional per outlet (cek matrix, audit, OutletModuleEnabled/Disabled@1).
  'module:enable': {
    usage: '--tenant-code <KODE> --outlet-code <KODE> --module <MOD_X> --note <catatan>',
    options: ['tenant-code', 'outlet-code', 'module', 'note'],
  },
  'module:disable': {
    usage: '--tenant-code <KODE> --outlet-code <KODE> --module <MOD_X> --note <catatan>',
    options: ['tenant-code', 'outlet-code', 'module', 'note'],
  },
  'module:list': {
    usage: '--tenant-code <KODE> [--outlet-code <KODE>]',
    options: ['tenant-code', 'outlet-code'],
  },
  // CORE_IAM-008: reset kata sandi akun anggota tenant; sandi sementara dicetak sekali di stdout.
  'account:reset-password': {
    usage: '--tenant-code <KODE> --email <email> --note <catatan> [--multi-tenant-ack]',
    options: ['tenant-code', 'email', 'note'],
    flags: ['multi-tenant-ack'],
  },
} as const satisfies Record<
  string,
  { usage: string; options: readonly string[]; flags?: readonly string[] }
>;
type Command = keyof typeof COMMANDS;
const USAGE = Object.entries(COMMANDS)
  .map(([c, d]) => `pemakaian: cli.js ${c} ${d.usage}`)
  .join('\n');

/** Pesan galat tanpa parameter query (DrizzleQueryError memuat params, termasuk hash kata sandi). */
function safeMessage(e: unknown): string {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  return cause instanceof Error ? (cause.message.split('\n')[0] ?? '') : 'galat tidak dikenal';
}

const isCommand = (c: string | undefined): c is Command =>
  c !== undefined && Object.hasOwn(COMMANDS, c);

type Values = Record<string, string | boolean | undefined>;
/** Nilai string saja (opsi string); flag boolean dibaca terpisah. */
const str = (v: Values, k: string) => (typeof v[k] === 'string' ? v[k] : undefined);

function run(command: Command, values: Values, deps: CliDeps) {
  const v = Object.fromEntries(Object.keys(values).map((k) => [k, str(values, k)]));
  if (command === 'provision:tenant') {
    return new ProvisionTenant(
      deps.tenantDb,
      new TenantDefaultsAdapter(permissionRegistry()),
    ).execute({
      code: v.code,
      name: v.name,
      ownerEmail: v['owner-email'],
      ownerName: v['owner-name'],
      note: v.note,
    });
  }
  const resolver = new TenantCodeResolver(deps.db);
  const defined = (o: Values) =>
    Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined));
  if (command === 'module:list') {
    return new ListOutletModules(deps.tenantDb, resolver, new OutletLookupAdapter()).execute(
      defined({ tenantCode: v['tenant-code'], outletCode: v['outlet-code'] }),
    );
  }
  if (command === 'module:enable' || command === 'module:disable') {
    return new ToggleOutletModule(deps.tenantDb, resolver, new OutletLookupAdapter()).execute(
      defined({
        tenantCode: v['tenant-code'],
        outletCode: v['outlet-code'],
        module: v.module,
        note: v.note,
      }),
      command === 'module:enable',
    );
  }
  if (command === 'account:reset-password') {
    return new ResetAccountPassword(
      deps.tenantDb,
      resolver,
      new AccountAuth(deps.db),
      new SessionRevokerAdapter(),
    ).execute(
      defined({
        tenantCode: v['tenant-code'],
        email: v.email,
        note: v.note,
        multiTenantAck: values['multi-tenant-ack'] === true,
      }),
    );
  }
  if (command === 'roles:sync') {
    return new SyncTenantRoles(
      deps.tenantDb,
      resolver,
      new RoleDefaultsSyncAdapter(permissionRegistry()),
    ).execute({ tenantCode: v['tenant-code'], note: v.note });
  }
  return new CreateOutlet(deps.tenantDb, resolver, new OutletCreatorAdapter()).execute(
    Object.fromEntries(
      Object.entries({
        tenantCode: v['tenant-code'],
        code: v.code,
        name: v.name,
        timezone: v.timezone,
        dayCutoff: v['day-cutoff'],
        npwpd: v.npwpd,
        receiptHeader: v['receipt-header'],
        receiptFooter: v['receipt-footer'],
        note: v.note,
      }).filter(([, x]) => x !== undefined),
    ),
  );
}

export async function runCli(argv: string[], deps: CliDeps, io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  if (!isCommand(command)) {
    io.err(USAGE);
    return 2;
  }
  let values: Values;
  const spec: { options: readonly string[]; flags?: readonly string[] } = COMMANDS[command];
  try {
    ({ values } = parseArgs({
      args: rest,
      strict: true,
      allowPositionals: false,
      options: Object.fromEntries<typeof STRING | typeof FLAG>([
        ...spec.options.map((o) => [o, STRING] as const),
        ...(spec.flags ?? []).map((f) => [f, FLAG] as const),
      ]),
    }) as { values: Values });
  } catch (e) {
    io.err(`${safeMessage(e)}\n${USAGE}`);
    return 2;
  }
  try {
    const result = await run(command, values, deps);
    io.out(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof ProvisionUsageError) {
      io.err(`${e.message}\n${USAGE}`);
      return 2;
    }
    io.err(`${command} gagal, transaksi dibatalkan: ${safeMessage(e)}`);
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
    const db = drizzle({ client: pool });
    process.exitCode = await runCli(
      process.argv.slice(2),
      { tenantDb: new TenantDb(db), db },
      {
        out: (l) => process.stdout.write(`${l}\n`),
        err: (l) => process.stderr.write(`${l}\n`),
      },
    );
  } finally {
    await pool.end();
  }
}
