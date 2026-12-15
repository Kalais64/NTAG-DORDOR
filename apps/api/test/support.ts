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
  category: string;
  product: string;
  modifierGroup: string;
  paymentMethod: string;
  order: string;
  orderLine: string;
  businessDay: string;
  account: string;
}
const ids = (): TenantIds => ({
  tenant: uuidv7(),
  outlet: uuidv7(),
  user: uuidv7(),
  role: uuidv7(),
  category: uuidv7(),
  product: uuidv7(),
  modifierGroup: uuidv7(),
  paymentMethod: uuidv7(),
  order: uuidv7(),
  orderLine: uuidv7(),
  businessDay: uuidv7(),
  account: uuidv7(),
});
export const A: TenantIds = ids();
export const B: TenantIds = ids();

type Row = Record<string, unknown>;
const day = () => new Date(Date.now() + 86_400_000);
/** Baris seed (n=1) memakai ID tetap/outlet seed; n≥2 memakai nilai baru agar kunci unik berbeda. */
const pick = (n: number, seed: string) => (n === 1 ? seed : uuidv7());
const taxSnapshot = {
  price_includes_tax: false,
  tax_bp: 1000,
  sc_bp: 0,
  sc_base: 'after_discount',
  tax_on_service_charge: true,
  cash_rounding_mode: 'none',
  cash_rounding_unit: 100,
};

const taxSettingsJson = {
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: 0,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'none',
  cashRoundingUnit: 100,
};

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
  // CORE_IAM-002: buku izin bawaan (append-only).
  'iam.role_default_grant': (t, n) => ({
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
  // PLATFORM-005: hash SHA-256 hex (64) unik dari dua UUID.
  'iam.auth_session': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    user_id: t.user,
    device_id: uuidv7(),
    kind: 'pos_pin',
    family_id: uuidv7(),
    refresh_token_hash: (uuidv7() + uuidv7()).replaceAll('-', ''),
    expires_at: day(),
    family_expires_at: day(),
  }),
  // CORE_IAM-002: throttle PIN per perangkat (device_id tanpa FK; unik per tenant).
  'iam.pin_device_throttle': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    device_id: uuidv7(),
    window_started_at: new Date(),
    failed_count: 1,
  }),
  'device.device': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    code: `K${String(n)}`,
    kind: 'pos',
    platform: 'android',
  }),
  // ── PLATFORM-002 (urutan = urutan insert: induk sebelum anak FK)
  'catalog.category': (t, n) => ({
    id: pick(n, t.category),
    tenant_id: t.tenant,
    name: 'Kopi',
  }),
  'catalog.product': (t, n) => ({
    id: pick(n, t.product),
    tenant_id: t.tenant,
    category_id: t.category,
    name: 'Latte',
  }),
  'catalog.variant': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    product_id: t.product,
    sku: `S-${String(n)}`,
    name: 'Medium',
    base_price: 32000,
  }),
  // CORE_CATALOG-003: modifier (induk sebelum anak FK). n≥2 pada tautan = grup lain (tanpa baris; hanya untuk uji RLS).
  'catalog.modifier_group': (t, n) => ({
    id: pick(n, t.modifierGroup),
    tenant_id: t.tenant,
    code: `G-${String(n)}`,
    name: 'Susu',
  }),
  'catalog.modifier_option': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    group_id: t.modifierGroup,
    code: `O-${String(n)}`,
    name: 'Oat Milk',
    price_delta: 8000,
  }),
  'catalog.product_modifier_group': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    product_id: t.product,
    group_id: pick(n, t.modifierGroup),
  }),
  'catalog.price_snapshot': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    catalog_version: n,
    prices: { variants: {}, options: {} },
  }),
  'catalog.catalog_version': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: pick(n, t.outlet),
  }),
  'pos.outlet_tax_settings': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: pick(n, t.outlet),
  }),
  // CORE_POS-005: versi yang digantikan; FK (tenant, outlet) → outlet_tax_settings seed.
  'pos.tax_settings_history': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    version: n,
    settings: JSON.stringify(taxSettingsJson),
  }),
  'pos.outlet_payment_method': (t, n) => ({
    id: pick(n, t.paymentMethod),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    code: n === 1 ? 'cash' : `cash_${String(n)}`,
    kind: 'cash',
    label: 'Tunai',
  }),
  'pos.order': (t, n) => ({
    id: pick(n, t.order),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    receipt_no: `SNP-K1-${String(n).padStart(4, '0')}`,
    device_id: uuidv7(),
    cashier_user_id: t.user,
    service_type: 'take_away',
    status: 'paid',
    business_date: '2026-12-02',
    ...taxSnapshot,
    tax_settings_version: 1,
  }),
  'pos.order_line': (t, n) => ({
    id: pick(n, t.orderLine),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    order_id: t.order,
    line_no: n,
    variant_id: uuidv7(),
    product_id: t.product,
    name_snapshot: 'Latte',
    variant_name_snapshot: 'Medium',
    unit_price: 32000,
    qty: '1',
    taxable: true,
    gross_amount: 32000,
    net_amount: 32000,
  }),
  // CORE_POS-007: salinan opsi; FK komposit (tenant, outlet, order_line) → baris seed.
  'pos.order_line_modifier': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    order_line_id: t.orderLine,
    modifier_option_id: uuidv7(),
    modifier_group_id: uuidv7(),
    group_name_snapshot: 'Susu',
    option_name_snapshot: 'Oat Milk',
    price_delta: 8000,
    qty_per_unit: 1,
  }),
  'pos.payment': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    order_id: t.order,
    payment_method_id: t.paymentMethod,
    kind: 'cash',
    amount: 35200,
  }),
  'shift.outlet_shift_settings': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: pick(n, t.outlet),
  }),
  'shift.business_day': (t, n) => ({
    id: pick(n, t.businessDay),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    business_date: `2026-11-${String(n).padStart(2, '0')}`,
  }),
  'shift.shift': (t) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: t.outlet,
    device_id: uuidv7(),
    business_day_id: t.businessDay,
    opened_by: t.user,
    opened_at: new Date(),
    opening_float: 0,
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
  'platform.processed_event': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    event_id: uuidv7(),
    handler: `core-pos.fixture-${String(n)}`,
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
  'platform.outlet_module': (t, n) => ({
    id: uuidv7(),
    tenant_id: t.tenant,
    outlet_id: pick(n, t.outlet),
    module: 'MOD_KDS',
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

/**
 * Pool pg untuk test: 57P01 (`admin_shutdown`) dari koneksi idle saat database/container ditutup diabaikan.
 * `pool.end()` selesai sebelum socket klien benar-benar tertutup, jadi `db.stop()` sesudahnya bisa memicu galat ini
 * di event `error` pool; tanpa pendengar, Vitest mencatat Unhandled Error dan run gagal (CI flaky, PR #41).
 * Galat lain tetap dilempar agar terlihat.
 */
export function testPool(url: string, max: number): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, max });
  pool.on('error', (err: Error & { code?: string }) => {
    if (err.code !== '57P01') throw err;
  });
  return pool;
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
  const appPool = testPool(db.url('app'), 2);
  const tenantDb = new TenantDb(drizzle({ client: appPool }));
  if (seed) {
    const migrator = await db.connect('migrator');
    const admin = await db.connect('admin');
    for (const [t, code] of [
      [A, 'KOTA'],
      [B, 'SINAR'],
    ] as const) {
      await migrator.query(
        `insert into platform.tenant (id, code, name, status) values ($1, $2, $2, 'active')`,
        [t.tenant, code],
      );
      await adminInsert(admin, 'platform.account', {
        id: t.account,
        email: `owner-${code.toLowerCase()}@contoh.id`,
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
