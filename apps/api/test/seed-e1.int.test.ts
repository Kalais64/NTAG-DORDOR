// AC3 PLATFORM-002: seed E1 bagian 2 (katalog, setelan pajak & shift, metode bayar) idempoten, nilai = E1-seed.md.
// Bagian 1 (tenant, outlet, staf, perangkat) milik PLATFORM-004; di sini hanya prasyaratnya (tenant + outlet, ID E1_IDS).
import { DEFAULT_OUTLET_TAX_SETTINGS } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1 } from '../src/seed/e1.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { E1_EXTENSIONS } from '../src/seed/extensions.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
/** Jumlah baris per tabel setelah seed bagian 2 (E1-seed.md: 3 outlet, 2 varian per tenant). */
const EXPECTED_ROWS = {
  'catalog.category': 2,
  'catalog.product': 2,
  'catalog.variant': 4,
  'catalog.catalog_version': 0, // dibuat lazy oleh core-catalog
  'pos.outlet_tax_settings': 3,
  'pos.outlet_payment_method': 3,
  'shift.outlet_shift_settings': 3,
  'pos.order': 0,
  'pos.order_line': 0,
  'pos.payment': 0,
  'shift.business_day': 0,
  'shift.shift': 0,
};

let h: Harness;
let admin: pg.Client;

async function seedPart1Prerequisites(): Promise<void> {
  const migrator = await h.db.connect('migrator');
  try {
    for (const [id, code, name] of [
      [I.tenant.A, 'KOTA', 'KOTA Coffee'],
      [I.tenant.B, 'SINAR', 'Sinar Pagi Kopi'],
    ] as const)
      await migrator.query(
        `insert into platform.tenant (id, code, name, status) values ($1, $2, $3, 'active')`,
        [id, code, name],
      );
  } finally {
    await migrator.end();
  }
  const outlets = [
    [I.tenant.A, I.outlet.A_SNP, 'SNP', 'Senopati', 'Asia/Jakarta', '05:00'],
    [I.tenant.A, I.outlet.A_KMG, 'KMG', 'Kemang', 'Asia/Jakarta', '04:00'],
    [I.tenant.B, I.outlet.B_SNP, 'SNP', 'Pettarani', 'Asia/Makassar', '04:00'],
  ] as const;
  for (const [tenant, id, code, name, tz, cutoff] of outlets)
    await h.tenantDb.withTenant(forSeed(tenant), (tx) =>
      tx.execute(sql`insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status)
                     values (${id}, ${tenant}, ${code}, ${name}, ${tz}, ${cutoff}, 'active')`),
    );
}

async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const fqn of Object.keys(EXPECTED_ROWS)) {
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from ${fqn.replace(/\.(.+)$/, '."$1"')}`,
    );
    out[fqn] = rows[0]?.n ?? -1;
  }
  return out;
}

async function taxSettings(outlet: string) {
  const { rows } = await admin.query<Record<string, unknown>>(
    `select price_includes_tax as "priceIncludesTax", tax_bp as "taxBp", sc_bp as "scBp", sc_base as "scBase",
            tax_on_service_charge as "taxOnServiceCharge", cash_rounding_mode as "cashRoundingMode",
            cash_rounding_unit as "cashRoundingUnit", version
       from pos.outlet_tax_settings where outlet_id = $1`,
    [outlet],
  );
  return rows;
}

async function shiftSettings(outlet: string) {
  const { rows } = await admin.query<Record<string, unknown>>(
    `select default_opening_float::text as float, cash_variance_tolerance::text as tolerance,
            cash_out_approval_limit::text as "approvalLimit", blind_close as blind,
            day_auto_close_delay_minutes as delay
       from shift.outlet_shift_settings where outlet_id = $1`,
    [outlet],
  );
  return rows;
}

const shiftDefaults = (float: string) => [
  { float, tolerance: '10000', approvalLimit: '100000', blind: true, delay: 60 },
];

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  await seedPart1Prerequisites();
});
afterAll(async () => {
  await h.stop();
});

describe('AC3 seed E1 bagian 2 (seed-e1)', () => {
  it('dijalankan 2× menghasilkan jumlah baris yang sama dengan E1-seed.md', async () => {
    await seedE1Part2(h.tenantDb);
    const first = await counts();
    expect(first).toEqual(EXPECTED_ROWS);
    await seedE1Part2(h.tenantDb);
    expect(await counts()).toEqual(first);
  });

  it('katalog per tenant: Kopi › produk kena PB1, Medium (default) + Large', async () => {
    const { rows } = await admin.query<Record<string, unknown>>(
      `select p.tenant_id as tenant, c.name as category, p.name as product, p.taxable,
              v.id, v.name as variant, v.base_price::text as price, v.is_default as "isDefault", v.status
         from catalog.variant v
         join catalog.product p on p.tenant_id = v.tenant_id and p.id = v.product_id
         join catalog.category c on c.tenant_id = p.tenant_id and c.id = p.category_id
        order by v.id`,
    );
    const row = (tenant: string, product: string, id: string, variant: string, price: string) => ({
      tenant,
      category: 'Kopi',
      product,
      taxable: true,
      id,
      variant,
      price,
      isDefault: variant === 'Medium',
      status: 'active',
    });
    expect(rows).toEqual([
      row(I.tenant.A, 'Aren Palm Latte', I.catalogA.medium, 'Medium', '32000'),
      row(I.tenant.A, 'Aren Palm Latte', I.catalogA.large, 'Large', '38000'),
      row(I.tenant.B, 'Iced Americano', I.catalogB.medium, 'Medium', '28000'),
      row(I.tenant.B, 'Iced Americano', I.catalogB.large, 'Large', '33000'),
    ]);
  });

  it('setelan pajak: A·SNP dan B·SNP non-default, A·KMG = default kontrak', async () => {
    const v1 = { version: 1 };
    expect(await taxSettings(I.outlet.A_SNP)).toEqual([
      {
        ...DEFAULT_OUTLET_TAX_SETTINGS,
        scBp: 500,
        cashRoundingMode: 'down',
        cashRoundingUnit: 500,
        ...v1,
      },
    ]);
    expect(await taxSettings(I.outlet.A_KMG)).toEqual([{ ...DEFAULT_OUTLET_TAX_SETTINGS, ...v1 }]);
    expect(await taxSettings(I.outlet.B_SNP)).toEqual([
      { ...DEFAULT_OUTLET_TAX_SETTINGS, priceIncludesTax: true, ...v1 },
    ]);
  });

  it('setelan shift: kas awal A·SNP Rp200.000, lainnya default (Rp0)', async () => {
    expect(await shiftSettings(I.outlet.A_SNP)).toEqual(shiftDefaults('200000'));
    expect(await shiftSettings(I.outlet.A_KMG)).toEqual(shiftDefaults('0'));
    expect(await shiftSettings(I.outlet.B_SNP)).toEqual(shiftDefaults('0'));
  });

  it('metode bayar: tiap outlet satu `cash` "Tunai" aktif', async () => {
    const { rows } = await admin.query<Record<string, unknown>>(
      `select outlet_id as outlet, kind, label, provider, is_active as active
         from pos.outlet_payment_method order by outlet_id`,
    );
    const cash = (outlet: string) => ({
      outlet,
      kind: 'cash',
      label: 'Tunai',
      provider: 'manual',
      active: true,
    });
    expect(rows).toEqual(
      [I.outlet.A_SNP, I.outlet.A_KMG, I.outlet.B_SNP].sort().map((o) => cash(o)),
    );
  });

  it('outlet SNP ada di A dan B; SNP kedua di A ditolak', async () => {
    const { rows } = await admin.query<Record<string, unknown>>(
      `select tenant_id as tenant from iam.outlet where code = 'SNP' order by tenant_id`,
    );
    expect(rows).toEqual([{ tenant: I.tenant.A }, { tenant: I.tenant.B }]);
    const dup = h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      tx.execute(sql`insert into iam.outlet (tenant_id, id, code, name)
                     values (${I.tenant.A}, ${'01a22ee6-b000-7000-8000-0000000a1999'}, 'SNP', 'Senopati 2')`),
    );
    expect(await sqlState(dup)).toBe('23505');
  });
});

describe('db:seed:e1 = bagian 1 + 2 (E1_EXTENSIONS) memulihkan nilai seed', () => {
  async function seedFull(): Promise<void> {
    const pool = new pg.Pool({ connectionString: h.db.url('migrator'), max: 1 });
    try {
      await seedE1({
        migrator: drizzle({ client: pool }),
        tenantDb: h.tenantDb,
        extensions: E1_EXTENSIONS,
      });
    } finally {
      await pool.end();
    }
  }

  it('bagian 2 terdaftar sebagai ekstensi', () => {
    expect(E1_EXTENSIONS.map((e) => e.name)).toEqual([expect.stringMatching(/^e1-part2/)]);
  });

  it('nilai yang diubah kembali ke seed; version pajak naik hanya pada baris yang dipulihkan', async () => {
    await seedFull();
    const baseline = await counts();
    expect(baseline).toEqual(EXPECTED_ROWS);
    await admin.query(
      `update catalog.variant set base_price = 1, status = 'archived' where id = $1`,
      [I.catalogA.medium],
    );
    await admin.query(`update catalog.product set name = 'Diubah' where id = $1`, [
      I.catalogB.americano,
    ]);
    await admin.query(`update pos.outlet_tax_settings set sc_bp = 0 where outlet_id = $1`, [
      I.outlet.A_SNP,
    ]);
    await admin.query(
      `update shift.outlet_shift_settings set blind_close = false where outlet_id = $1`,
      [I.outlet.B_SNP],
    );
    await admin.query(
      `update pos.outlet_payment_method set label = 'X', is_active = false where id = $1`,
      [I.paymentMethod.A_KMG],
    );
    const versionBefore = async (o: string) => (await taxSettings(o))[0]?.version;
    const kmgVersion = await versionBefore(I.outlet.A_KMG);
    const snpVersion = await versionBefore(I.outlet.A_SNP);

    await seedFull();

    expect(await counts()).toEqual(baseline);
    const { rows: v } = await admin.query<Record<string, unknown>>(
      `select base_price::text as price, status from catalog.variant where id = $1`,
      [I.catalogA.medium],
    );
    expect(v).toEqual([{ price: '32000', status: 'active' }]);
    const { rows: p } = await admin.query<{ name: string }>(
      `select name from catalog.product where id = $1`,
      [I.catalogB.americano],
    );
    expect(p).toEqual([{ name: 'Iced Americano' }]);
    expect(await taxSettings(I.outlet.A_SNP)).toEqual([
      {
        ...DEFAULT_OUTLET_TAX_SETTINGS,
        scBp: 500,
        cashRoundingMode: 'down',
        cashRoundingUnit: 500,
        version: Number(snpVersion) + 1,
      },
    ]);
    expect(await versionBefore(I.outlet.A_KMG)).toBe(kmgVersion);
    expect(await shiftSettings(I.outlet.B_SNP)).toEqual(shiftDefaults('0'));
    const { rows: pm } = await admin.query<Record<string, unknown>>(
      `select label, is_active as active from pos.outlet_payment_method where id = $1`,
      [I.paymentMethod.A_KMG],
    );
    expect(pm).toEqual([{ label: 'Tunai', active: true }]);
  });
});
