// Harness test PLATFORM-004: CLI provisioning dengan stdout tertangkap, panggilan fungsi SQL langsung, dan SET ROLE sys_fn.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { runCli } from '../src/cli.js';
import type { CliDeps } from '../src/cli.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Db, TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { seedE1 } from '../src/seed/e1.js';
import { sqlState } from './support.js';
import type { Harness } from './support.js';

export interface CliRun {
  exit: number;
  stdout: string;
  stderr: string;
  result: Record<string, unknown> | undefined;
}

export type CliArgs = Partial<
  Record<'code' | 'name' | 'owner-email' | 'owner-name' | 'note', string>
>;

export const validArgs = (code: string, email = `${code.toLowerCase()}@contoh.id`): CliArgs => ({
  code,
  name: `Kopi ${code}`,
  'owner-email': email,
  'owner-name': 'Citra',
  note: 'pilot',
});

/** `provision:tenant` tidak memakai pool tanpa konteks (resolver); akses = galat test yang jelas. */
const NO_DB = new Proxy(
  {},
  {
    get() {
      throw new Error('provision:tenant tidak boleh memakai db tanpa konteks');
    },
  },
) as unknown as Db;

/** Jalankan satu perintah CLI dengan stdout/stderr tertangkap. */
export async function runCommand(
  deps: CliDeps,
  command: string,
  args: Record<string, string>,
): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const argv = [command, ...Object.entries(args).flatMap(([k, v]) => [`--${k}`, v])];
  const exit = await runCli(argv, deps, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return {
    exit,
    stdout: out.join('\n'),
    stderr: err.join('\n'),
    result: out[0] ? (JSON.parse(out[0]) as Record<string, unknown>) : undefined,
  };
}

export function cli(tenantDb: TenantDb, args: CliArgs): Promise<CliRun> {
  return runCommand({ tenantDb, db: NO_DB }, 'provision:tenant', args);
}

export interface FnArgs {
  tenantId: string;
  code: string;
  name?: string;
  email?: string;
  hash?: string;
  ownerUserId?: string;
  note?: string;
}

/** Panggil `platform.provision_tenant` sebagai app di konteks `ctxTenant` (bukan lewat use case). */
export async function callFn(
  tenantDb: TenantDb,
  ctxTenant: string,
  a: FnArgs,
): Promise<{ ok: boolean; code?: string; accountCreated?: boolean }> {
  return tenantDb.withTenant(forSeed(ctxTenant), async (tx) => {
    const { rows } = await tx.execute<{ r: { ok: boolean; code?: string } }>(
      sql`select platform.provision_tenant(${a.tenantId}::uuid, ${a.code}, ${a.name ?? 'Kopi'},
            ${a.email ?? `${a.code.toLowerCase()}@contoh.id`}, ${a.hash ?? '$argon2id$v=19$uji'},
            ${a.ownerUserId ?? a.tenantId}::uuid, ${a.note ?? 'uji'}) as r`,
    );
    const r = rows[0]?.r;
    if (!r) throw new Error('tanpa hasil');
    return r;
  });
}

/** Satu pernyataan sebagai `sys_fn` (superuser → SET LOCAL ROLE), selalu di-rollback. SQLSTATE atau baris. */
export async function asSysFn(
  admin: pg.Client,
  text: string,
): Promise<{ state?: string; rows?: Record<string, unknown>[] }> {
  await admin.query('begin');
  try {
    await admin.query('set local role sys_fn');
    let rows: Record<string, unknown>[] = [];
    const state = await sqlState(
      admin.query<Record<string, unknown>>(text).then((r) => (rows = r.rows)),
    );
    return state ? { state } : { rows };
  } finally {
    await admin.query('rollback');
  }
}

export async function setMaxPerHour(admin: pg.Client, n: number): Promise<void> {
  await admin.query(
    `update platform.platform_setting set value = $1::jsonb where key = 'provisioning.max_per_hour'`,
    [String(n)],
  );
}

export async function seedE1Into(h: Harness): Promise<void> {
  const pool = new pg.Pool({ connectionString: h.db.url('migrator'), max: 1 });
  try {
    await seedE1({ migrator: drizzle({ client: pool }), tenantDb: h.tenantDb });
  } finally {
    await pool.end();
  }
}

export async function count(
  admin: pg.Client,
  text: string,
  params: unknown[] = [],
): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from ${text}`,
    params,
  );
  return rows[0]?.n ?? -1;
}
