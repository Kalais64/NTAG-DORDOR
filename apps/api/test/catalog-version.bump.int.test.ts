// CORE_CATALOG-003 AC4 bagian 1 (`catalog-version.bump`): `CoreCatalog.bumpVersionOnce` — versi per outlet (semua
// status), `price_snapshot` versi lama, satu `CatalogChanged@1` per outlet, sekali per transaksi; snapshot append-only.
import { EVENT_REGISTRY } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const THIRD = uuidv7(); // outlet ketiga (`setup`), tanpa baris catalog_version
const GROUP = uuidv7();
const OAT = uuidv7();
let h: Harness;
let admin: pg.Client;

const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(I.tenant.A), fn);
const versions = async () => {
  const { rows } = await admin.query<{ outlet_id: string; version: number }>(
    'select outlet_id, version from catalog.catalog_version where tenant_id = $1',
    [I.tenant.A],
  );
  return Object.fromEntries(rows.map((r) => [r.outlet_id, r.version]));
};
const snapshots = async () =>
  (
    await admin.query<{ outlet_id: string; catalog_version: number; prices: unknown }>(
      'select outlet_id, catalog_version, prices from catalog.price_snapshot where tenant_id = $1 order by outlet_id, catalog_version',
      [I.tenant.A],
    )
  ).rows;
const events = async () =>
  (
    await admin.query<{ outlet_id: string; payload: unknown }>(
      `select outlet_id, payload from platform.outbox_event
        where tenant_id = $1 and type = 'CatalogChanged' and version = 1 order by outlet_id, id`,
      [I.tenant.A],
    )
  ).rows;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  await admin.query(
    `insert into iam.outlet (id, tenant_id, code, name) values ($1, $2, 'TGA', 'Outlet Ketiga')`,
    [THIRD, I.tenant.A],
  );
  await admin.query(`update iam.outlet set status = 'temporarily_closed' where id = $1`, [
    I.outlet.A_KMG,
  ]);
  await admin.query(
    `insert into catalog.catalog_version (id, tenant_id, outlet_id, version) values ($1, $3, $4, 5), ($2, $3, $5, 1)`,
    [uuidv7(), uuidv7(), I.tenant.A, I.outlet.A_SNP, I.outlet.A_KMG],
  );
  await admin.query(
    `insert into catalog.modifier_group (id, tenant_id, code, name, min_select, max_select) values ($1, $2, 'susu', 'Susu', 1, 1)`,
    [GROUP, I.tenant.A],
  );
  await admin.query(
    `insert into catalog.modifier_option (id, tenant_id, group_id, code, name, price_delta) values ($1, $2, $3, 'oat', 'Oat Milk', 8000)`,
    [OAT, I.tenant.A, GROUP],
  );
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 AC4 (catalog-version.bump)', () => {
  it('bumpVersionOnce 2× dalam satu transaksi: tiap outlet +1, snapshot versi lama, satu event per outlet', async () => {
    const outlets = [I.outlet.A_SNP, I.outlet.A_KMG, THIRD].sort();
    await asA(async (tx) => {
      await CoreCatalog.bumpVersionOnce(tx, 'modifier_change');
      await CoreCatalog.bumpVersionOnce(tx, 'modifier_change');
    });
    expect(await versions()).toEqual({ [I.outlet.A_SNP]: 6, [I.outlet.A_KMG]: 2, [THIRD]: 2 });

    const snaps = await snapshots();
    expect(snaps.map((s) => [s.outlet_id, s.catalog_version])).toEqual(
      outlets.map((o) => [o, o === I.outlet.A_SNP ? 5 : 1]),
    );
    for (const s of snaps)
      expect(s.prices).toMatchObject({
        variants: {
          [I.catalogA.large]: {
            price: 38000,
            taxable: true,
            productId: I.catalogA.arenLatte,
            name: 'Large',
            status: 'active',
          },
          [I.catalogA.medium]: { price: 32000, status: 'active' },
        },
        options: { [OAT]: { priceDelta: 8000, name: 'Oat Milk', status: 'active' } },
      });

    const evs = await events();
    expect(evs).toEqual(
      outlets.map((o) => ({ outlet_id: o, payload: { outletId: o, reason: 'modifier_change' } })),
    );
    const sse = EVENT_REGISTRY.get('CatalogChanged@1')?.sse;
    expect(evs.map((e) => sse?.(e.payload))).toEqual(outlets.map((o) => ({ outletId: o })));
  });

  it('penanda hanya untuk transaksi itu: transaksi berikutnya naik lagi; rollback = tanpa jejak', async () => {
    await asA((tx) => CoreCatalog.bumpVersionOnce(tx, 'modifier_change'));
    expect((await versions())[I.outlet.A_SNP]).toBe(7);
    const failed = asA(async (tx) => {
      await CoreCatalog.bumpVersionOnce(tx, 'modifier_change');
      throw new Error('batal');
    });
    await expect(failed).rejects.toThrow('batal');
    expect((await versions())[I.outlet.A_SNP]).toBe(7);
    expect((await snapshots()).length).toBe(6);
    expect((await events()).length).toBe(6);
  });

  it('dua transaksi paralel diserialkan kunci catalog.write: masing-masing +1, tanpa bentrok snapshot', async () => {
    await Promise.all(
      [1, 2].map(() => asA((tx) => CoreCatalog.bumpVersionOnce(tx, 'modifier_change'))),
    );
    expect(await versions()).toEqual({ [I.outlet.A_SNP]: 9, [I.outlet.A_KMG]: 5, [THIRD]: 5 });
    const snp = (await snapshots()).filter((s) => s.outlet_id === I.outlet.A_SNP);
    expect(snp.map((s) => s.catalog_version)).toEqual([5, 6, 7, 8]);
  });

  it('price_snapshot append-only: app UPDATE/DELETE ditolak (42501), baris tetap', async () => {
    for (const stmt of [
      sql`update catalog.price_snapshot set catalog_version = catalog_version`,
      sql`delete from catalog.price_snapshot`,
    ])
      expect(await sqlState(asA((tx) => tx.execute(stmt)))).toBe('42501');
    expect((await snapshots()).length).toBe(12);
  });

  it('bentrok price_snapshot (versi lama sudah ada) → gagal keras 23505, tanpa versi/snapshot/event baru', async () => {
    const before = {
      v: await versions(),
      n: (await snapshots()).length,
      e: (await events()).length,
    };
    await admin.query(
      `insert into catalog.price_snapshot (id, tenant_id, outlet_id, catalog_version, prices) values ($1, $2, $3, $4, '{}')`,
      [uuidv7(), I.tenant.A, I.outlet.A_SNP, before.v[I.outlet.A_SNP]],
    );
    expect(await sqlState(asA((tx) => CoreCatalog.bumpVersionOnce(tx, 'modifier_change')))).toBe(
      '23505',
    );
    expect({
      v: await versions(),
      n: (await snapshots()).length,
      e: (await events()).length,
    }).toEqual({
      ...before,
      n: before.n + 1,
    });
  });
});
