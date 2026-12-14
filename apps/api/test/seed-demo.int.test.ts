// Integrasi seed DEMO (`db:seed:demo`):
// 1. Tenant & outlet dibuat lewat CLI operator (provision:tenant / outlet:create, ADR-002).
// 2. Idempoten: dijalankan 2× menghasilkan jumlah baris persis sama tanpa duplikat atau audit provisioning ganda.
// 3. Isolasi tenant: hanya menyentuh tenant DEMO, data tenant lain (E1 / OTHER) utuh dan tidak saling terlihat.
// 4. Pagar (temuan supervisor PR #106): tenant nyata yang sudah ada ditolak tanpa perubahan; NODE_ENV=production
//    butuh allowDemo; token_version perangkat tidak pernah direset; staf hanya lewat ID deterministik.
import { DEFAULT_PAYMENT_METHODS } from '@seduhin/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCli } from '../src/cli.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { demoUuid, seedDemo } from '../src/seed/demo.js';
import {
  DEMO_CATEGORIES,
  DEMO_MODIFIER_GROUPS,
  DEMO_PRODUCTS,
  DEMO_STAFF,
} from '../src/seed/demo-data.js';
import { seedE1 } from '../src/seed/e1.js';
import { E1_EXTENSIONS } from '../src/seed/extensions.js';
import { startHarness, testPool } from './support.js';
import type { Harness } from './support.js';

const TENANT_TABLES = [
  'iam.outlet',
  'iam."user"',
  'iam.user_outlet_role',
  'device.device',
  'catalog.category',
  'catalog.product',
  'catalog.variant',
  'catalog.modifier_group',
  'catalog.modifier_option',
  'catalog.product_modifier_group',
  'pos.outlet_tax_settings',
  'pos.outlet_payment_method',
  'shift.outlet_shift_settings',
] as const;

let h: Harness;
let admin: pg.Client;
let migratorPool: pg.Pool;

async function countsForTenant(tenantId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const tbl of TENANT_TABLES) {
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from ${tbl} where tenant_id = $1`,
      [tenantId],
    );
    out[tbl] = rows[0]?.n ?? -1;
  }
  return out;
}

/** Potret data tenant yang dulu bisa ditimpa seed demo (PIN/lockout owner, pajak, perangkat, katalog, audit). */
async function snapshot(tenantId: string): Promise<unknown> {
  const q = async (text: string): Promise<unknown[]> =>
    (await admin.query<Record<string, unknown>>(text, [tenantId])).rows;
  return {
    counts: await countsForTenant(tenantId),
    users: await q(
      `select id, display_name, pin_hash, pin_failed_count, pin_locked_until, pin_blocked_at, status
       from iam."user" where tenant_id = $1 order by id`,
    ),
    tax: await q(`select * from pos.outlet_tax_settings where tenant_id = $1 order by outlet_id`),
    devices: await q(`select * from device.device where tenant_id = $1 order by id`),
    products: await q(
      `select id, name, status from catalog.product where tenant_id = $1 order by id`,
    ),
    audit: await q(`select id from platform.audit_log where tenant_id = $1 order by id`),
  };
}

async function totalCounts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const tbl of TENANT_TABLES) {
    const { rows } = await admin.query<{ n: number }>(`select count(*)::int as n from ${tbl}`);
    out[tbl] = rows[0]?.n ?? -1;
  }
  return out;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  migratorPool = testPool(h.db.url('migrator'), 1);
  // Seed tenant lain (E1: KOTA & SINAR) lebih dulu untuk membuktikan seed DEMO terisolasi penuh.
  await seedE1({
    migrator: drizzle({ client: migratorPool }),
    tenantDb: h.tenantDb,
    extensions: E1_EXTENSIONS,
  });
});

afterAll(async () => {
  await migratorPool.end();
  await h.stop();
});

describe('db:seed:demo — idempoten & isolasi tenant', () => {
  it('membuat tenant+outlet via provisioning CLI, mengisi katalog+modifier+staf+pajak, idempoten 2×, dan terisolasi dari tenant lain', async () => {
    const migrator = drizzle({ client: migratorPool });
    const appDb = drizzle({ client: h.appPool });

    const { rows: otherTenants } = await admin.query<{ id: string; code: string }>(
      `select id, code from platform.tenant order by code`,
    );
    expect(otherTenants.map((t) => t.code)).toEqual(['KOTA', 'SINAR']);
    const otherBefore = new Map<string, Record<string, number>>();
    for (const t of otherTenants) otherBefore.set(t.id, await countsForTenant(t.id));

    // Jalankan pertama kali: buat tenant DEMO + outlet SNP via CLI operator.
    const first = await seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: 'DEMO' });
    expect(first.tenantCode).toBe('DEMO');
    expect(first.tenantCreated).toBe(true);
    expect(first.outletCreated).toBe(true);
    expect(first.ownerTempPassword).toBeTruthy();

    // Verifikasi artefak provisioning ADR-002 (subscription, membership, audit CLI).
    const { rows: subs } = await admin.query<{ status: string }>(
      `select status from platform.subscription where tenant_id = $1`,
      [first.tenantId],
    );
    expect(subs).toEqual([{ status: 'trial' }]);
    const { rows: audit1 } = await admin.query<{ action: string }>(
      `select action from platform.audit_log where tenant_id = $1 order by action`,
      [first.tenantId],
    );
    expect(audit1.map((a) => a.action)).toEqual([
      'outlet.create',
      'tenant.provision',
      'tenant.resolve',
    ]);

    const expectedDemoCounts: Record<string, number> = {
      'iam.outlet': 1,
      'iam."user"': DEMO_STAFF.length,
      'iam.user_outlet_role': DEMO_STAFF.length,
      'device.device': 1,
      'catalog.category': DEMO_CATEGORIES.length,
      'catalog.product': DEMO_PRODUCTS.length,
      'catalog.variant': DEMO_PRODUCTS.reduce((acc, p) => acc + p.variants.length, 0),
      'catalog.modifier_group': DEMO_MODIFIER_GROUPS.length,
      'catalog.modifier_option': DEMO_MODIFIER_GROUPS.reduce((acc, g) => acc + g.options.length, 0),
      'catalog.product_modifier_group': DEMO_PRODUCTS.reduce(
        (acc, p) => acc + p.modifierGroupCodes.length,
        0,
      ),
      'pos.outlet_tax_settings': 1,
      'pos.outlet_payment_method': DEFAULT_PAYMENT_METHODS.length,
      'shift.outlet_shift_settings': 1,
    };
    const demoCounts1 = await countsForTenant(first.tenantId);
    expect(demoCounts1).toEqual(expectedDemoCounts);
    const allCounts1 = await totalCounts();

    // Verifikasi POS menu & modifier terbaca lengkap lewat facade CoreCatalog.
    await h.tenantDb.withTenant(forSeed(first.tenantId), async (tx) => {
      const menu = await CoreCatalog.posMenu(tx);
      expect(menu.categories).toHaveLength(6);
      expect(menu.products).toHaveLength(26);
      const latte = menu.products.find((p) => p.name === 'Aren Palm Latte');
      expect(latte?.variants).toHaveLength(3);
      const firstVariantId = latte?.variants[0]?.id ?? '';
      const mods = await CoreCatalog.modifierGroupsFor(tx, [firstVariantId]);
      const groupCodes = (mods.get(firstVariantId) ?? []).map((g) => g.code);
      expect(groupCodes).toEqual(['MILK', 'SUGAR', 'ICE', 'ADDON_COFFEE']);
    });

    // Jalankan kedua kali: idempoten (jumlah baris & versi pajak persis sama, tanpa provision/outlet ulang).
    const second = await seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: 'DEMO' });
    expect(second.tenantId).toBe(first.tenantId);
    expect(second.outletId).toBe(first.outletId);
    expect(second.tenantCreated).toBe(false);
    expect(second.outletCreated).toBe(false);
    expect(second.ownerTempPassword).toBeUndefined();
    expect(await countsForTenant(first.tenantId)).toEqual(demoCounts1);
    expect(await totalCounts()).toEqual(allCounts1);

    const { rows: taxRows } = await admin.query<{ tax_bp: number; sc_bp: number; version: number }>(
      `select tax_bp, sc_bp, version from pos.outlet_tax_settings where tenant_id = $1`,
      [first.tenantId],
    );
    expect(taxRows).toEqual([{ tax_bp: 1000, sc_bp: 500, version: 1 }]);

    const { rows: audit2 } = await admin.query<{ action: string }>(
      `select action from platform.audit_log where tenant_id = $1 order by action`,
      [first.tenantId],
    );
    expect(audit2).toEqual(audit1);

    // Isolasi: tenant lain (KOTA & SINAR) tidak tersentuh dan tidak melihat katalog DEMO.
    for (const t of otherTenants) {
      expect(await countsForTenant(t.id)).toEqual(otherBefore.get(t.id));
      await h.tenantDb.withTenant(forSeed(t.id), async (tx) => {
        const menu = await CoreCatalog.posMenu(tx);
        expect(menu.products).toHaveLength(1);
      });
    }
  });

  it('menolak tenant non-demo yang sudah ada (E1 KOTA & tenant hasil provision:tenant biasa) tanpa mengubah data', async () => {
    const migrator = drizzle({ client: migratorPool });
    const appDb = drizzle({ client: h.appPool });
    const cli = async (argv: string[]) =>
      runCli(
        argv,
        { db: appDb, tenantDb: h.tenantDb },
        { out: () => undefined, err: () => undefined },
      );
    expect(
      await cli([
        'provision:tenant',
        ...['--code', 'KOPC', '--name', 'Kopi C', '--owner-email', 'citra@kopic.co.id'],
        ...['--owner-name', 'Citra', '--note', 'pilot'],
      ]),
    ).toBe(0);
    expect(
      await cli([
        'outlet:create',
        ...['--tenant-code', 'KOPC', '--code', 'SNP', '--name', 'Kopi C Senopati'],
        ...['--note', 'onboarding'],
      ]),
    ).toBe(0);

    for (const code of ['KOTA', 'KOPC']) {
      const { rows } = await admin.query<{ id: string }>(
        `select id from platform.tenant where code = $1`,
        [code],
      );
      const tenantId = rows[0]?.id ?? '';
      const before = await snapshot(tenantId);
      await expect(
        seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: code }),
      ).rejects.toThrow(/bukan tenant demo/);
      expect(await snapshot(tenantId)).toEqual(before);
    }
  });

  it('NODE_ENV=production ditolak tanpa allowDemo (tanpa menulis apa pun); dengan allowDemo berjalan', async () => {
    const migrator = drizzle({ client: migratorPool });
    const appDb = drizzle({ client: h.appPool });
    const totals = await totalCounts();
    const prod = { NODE_ENV: 'production' };
    await expect(
      seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: 'PRODX', env: prod }),
    ).rejects.toThrow(/--allow-demo/);
    const { rows } = await admin.query(`select 1 from platform.tenant where code = 'PRODX'`);
    expect(rows).toEqual([]);
    expect(await totalCounts()).toEqual(totals);

    const ok = await seedDemo({
      migrator,
      appDb,
      tenantDb: h.tenantDb,
      tenantCode: 'DEMO',
      env: prod,
      allowDemo: true,
    });
    expect(ok.tenantCreated).toBe(false);
  });

  it('seed ulang tidak mereset token_version: aktif tetap, dicabut dihidupkan dengan versi +1', async () => {
    const migrator = drizzle({ client: migratorPool });
    const appDb = drizzle({ client: h.appPool });
    const run = () => seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: 'DEMO' });
    const { tenantId } = await run();
    const dev = async () =>
      (
        await admin.query<{ status: string; token_version: number; revoked_at: Date | null }>(
          `select status, token_version, revoked_at from device.device where tenant_id = $1`,
          [tenantId],
        )
      ).rows;

    await admin.query(`update device.device set token_version = 3 where tenant_id = $1`, [
      tenantId,
    ]);
    expect((await run()).device.tokenVersion).toBe(3);
    expect(await dev()).toEqual([{ status: 'active', token_version: 3, revoked_at: null }]);

    await admin.query(
      `update device.device set status = 'revoked', revoked_at = now() where tenant_id = $1`,
      [tenantId],
    );
    expect((await run()).device.tokenVersion).toBe(4);
    expect(await dev()).toEqual([{ status: 'active', token_version: 4, revoked_at: null }]);
  });

  it('staf memakai ID deterministik (owner = keanggotaan akun demo) dan tidak mengambil alih user lain bernama sama', async () => {
    const migrator = drizzle({ client: migratorPool });
    const appDb = drizzle({ client: h.appPool });
    const run = () => seedDemo({ migrator, appDb, tenantDb: h.tenantDb, tenantCode: 'DEMO' });
    const { tenantId, ownerEmail } = await run();
    const other = uuidv7();
    await admin.query(
      `insert into iam."user" (id, tenant_id, display_name, status) values ($1, $2, 'sari lestari', 'disabled')`,
      [other, tenantId],
    );
    await run();

    const { rows: users } = await admin.query<{ id: string; display_name: string }>(
      `select id, display_name from iam."user" where tenant_id = $1 and status = 'active'`,
      [tenantId],
    );
    const { rows: owner } = await admin.query<{ user_id: string }>(
      `select m.user_id from platform.user_tenant_membership m
       join platform.account a on a.id = m.account_id where m.tenant_id = $1 and a.email = $2`,
      [tenantId, ownerEmail],
    );
    const expected = DEMO_STAFF.map((s) => ({
      id: s.role === 'owner' ? owner[0]?.user_id : demoUuid(tenantId, `staff:${s.key}`),
      display_name: s.name,
    }));
    expect(users).toEqual(expect.arrayContaining(expected));
    expect(users).toHaveLength(DEMO_STAFF.length);
    const { rows: untouched } = await admin.query(
      `select status, pin_hash from iam."user" where id = $1`,
      [other],
    );
    expect(untouched).toEqual([{ status: 'disabled', pin_hash: null }]);
  });
});
