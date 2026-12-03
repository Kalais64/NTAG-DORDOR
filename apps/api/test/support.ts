// Harness bersama test integrasi PLATFORM-001: database baru per file, migrasi sebagai `migrator`,
// tenant A/B ditulis `migrator`, data tenant ditulis `app` lewat withTenant(forSeed(...)) (E1-seed.md).
import { startTestDatabase } from '@seduhin/infra-postgres/testing';
import type { TestDatabase } from '@seduhin/infra-postgres/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { runMigrations } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';

export interface TenantIds {
  tenant: string;
  outlet: string;
  user: string;
  role: string;
  account: string;
}
const ids = (): TenantIds => ({
  tenant: uuidv7(),
  outlet: uuidv7(),
  user: uuidv7(),
  role: uuidv7(),
  account: uuidv7(),
});
export const A: TenantIds = ids();
export const B: TenantIds = ids();

type Row = Record<string, unknown>;
const day = () => new Date(Date.now() + 86_400_000);

/**
 * Baris contoh per tabel tenant. n=1 = baris seed; n≥2 = baris baru (kunci unik berbeda).
 * Test AC2 mengambil daftar tabel dari katalog dan GAGAL bila tabel baru belum punya fixture di sini.
 */
export const FIXTURES: Record<string, (t: TenantIds, n: number) => Row> = {
  'iam.outlet': (t, n) => ({
    id: n === 1 ? t.outlet : uuidv7(),
    tenant_id: t.tenant,
    code: n === 1 ? 'SNP' : `X${'Z'.repeat(n)}`,
    name: 'Outlet',
  }),
  'iam.user': (t, n) => ({
    id: n === 1 ? t.user : uuidv7(),
    tenant_id: t.tenant,
    display_name: 'Sari',
  }),
  'iam.role': (t, n) => ({
    id: n === 1 ? t.role : uuidv7(),
    tenant_id: t.tenant,
    code: `r${String(n)}`,
    name: 'Kasir',
  }),
  'iam.role_permission': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    role_id: t.role,
    permission: `p.${String(n)}`,
  }),
  'iam.user_outlet_role': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    user_id: t.user,
    role_id: t.role,
    outlet_id: n === 1 ? t.outlet : null,
  }),
  'device.device': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    code: `K${String(n)}`,
    kind: 'pos',
    platform: 'android',
  }),
  'platform.idempotency_record': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    key: uuidv7(),
    scope: 'test',
    request_hash: 'h',
    expires_at: day(),
  }),
  'platform.outbox_event': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    type: 'Test',
    version: 1,
    payload: {},
  }),
  'platform.subscription': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    status: 'trial',
  }),
  'platform.user_tenant_membership': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    account_id: t.account,
    user_id: t.user,
    status: 'active',
  }),
  'platform.audit_log': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    action: 'test',
    entity_type: 'x',
    entity_id: '1',
  }),
};

/**
 * Tabel tenant yang hanya ditulis fungsi SECURITY DEFINER (`sys_fn`, PLATFORM-004): app hanya SELECT, jadi baris
 * seed harness ditulis superuser. Akun (allowlist tanpa tenant_id) juga ditulis superuser.
 */
export const WRITTEN_BY_SYS_FN = new Set([
  'platform.subscription',
  'platform.user_tenant_membership',
]);

export async function adminInsert(client: pg.Client, table: string, row: Row): Promise<void> {
  const cols = Object.keys(row).map((c) => `"${c}"`);
  const params = Object.keys(row).map((_, i) => `$${String(i + 1)}`);
  await client.query(
    `insert into ${table} (${cols.join(', ')}) values (${params.join(', ')})`,
    Object.values(row),
  );
}

export function insertSql(table: string, row: Row) {
  const [schema = '', name = ''] = table.split('.');
  const cols = Object.keys(row).map((c) => sql.identifier(c));
  const vals = Object.values(row).map((v) => sql`${v}`);
  return sql`insert into ${sql.identifier(schema)}.${sql.identifier(name)} (${sql.join(cols, sql`, `)}) values (${sql.join(vals, sql`, `)})`;
}

export async function insertRow(tx: Tx, table: string, row: Row): Promise<void> {
  await tx.execute(insertSql(table, row));
}

export interface Harness {
  db: TestDatabase;
  appPool: pg.Pool;
  tenantDb: TenantDb;
  stop(): Promise<void>;
}

/** Database terisolasi + migrasi; `seed` = tenant A/B + satu baris per tabel fixture. */
export async function startHarness({ seed = true } = {}): Promise<Harness> {
  const db = await startTestDatabase();
  await runMigrations(db.url('migrator'));
  const appPool = new pg.Pool({ connectionString: db.url('app'), max: 2 });
  const tenantDb = new TenantDb(drizzle({ client: appPool }));
  if (seed) {
    const migrator = await db.connect('migrator');
    const admin = await db.connect('admin');
    for (const [t, code] of [
      [A, 'kota'],
      [B, 'sinar'],
    ] as const) {
      await migrator.query(
        `insert into platform.tenant (id, code, name, status) values ($1, $2, $2, 'active')`,
        [t.tenant, code],
      );
      await adminInsert(admin, 'platform.account', {
        id: t.account,
        email: `owner-${code}@contoh.id`,
        password_hash: '$argon2id$fixture',
      });
      await tenantDb.withTenant(forSeed(t.tenant), async (tx) => {
        for (const [table, make] of Object.entries(FIXTURES))
          if (!WRITTEN_BY_SYS_FN.has(table)) await insertRow(tx, table, make(t, 1));
      });
      for (const table of WRITTEN_BY_SYS_FN) {
        const make = FIXTURES[table];
        if (make) await adminInsert(admin, table, make(t, 1));
      }
    }
  }
  return {
    db,
    appPool,
    tenantDb,
    async stop() {
      await appPool.end();
      await db.stop();
    },
  };
}

/** Kode SQLSTATE dari promise yang gagal (undefined bila berhasil). */
export async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code;
  }
}
