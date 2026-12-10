// CORE_CATALOG-003 AC5 (`catalog-modifier.tenant-isolation`): `bumpVersionOnce`/`outletIdsOfTenant` konteks A tidak
// menyentuh/memuat data B; 4 tabel baru tanpa withTenant → ditolak RLS (PR 1/2); ModifierWriter & modifierGroupsFor
// konteks A tidak menautkan/mengubah/memuat grup, opsi, atau produk B (PR 2/2).
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ModifierWriter } from '../src/modules/core-catalog/application/modifier-writer.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { CoreIam } from '../src/modules/core-iam/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { changes, group, opt, seedGroup } from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const NEW_TABLES = [
  'catalog.modifier_group',
  'catalog.modifier_option',
  'catalog.product_modifier_group',
  'catalog.price_snapshot',
];
const GROUP_B = uuidv7();
const OPTION_B = uuidv7();
let h: Harness;
let admin: pg.Client;

const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(I.tenant.A), fn);
/** Keadaan B (superuser) yang tidak boleh berubah oleh konteks A. */
const stateB = async () =>
  (
    await admin.query<{ v: unknown; snaps: unknown; events: number }>(
      `select (select json_agg(json_build_object('o', outlet_id, 'v', version)) from catalog.catalog_version
                where tenant_id = $1) as v,
              (select json_agg(catalog_version) from catalog.price_snapshot where tenant_id = $1) as snaps,
              (select count(*)::int from platform.outbox_event where tenant_id = $1 and type = 'CatalogChanged')
                as events`,
      [I.tenant.B],
    )
  ).rows[0];
const countsB = async () => {
  const out: Record<string, number | undefined> = {};
  for (const fqn of NEW_TABLES) {
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from ${fqn} where tenant_id = $1`,
      [I.tenant.B],
    );
    out[fqn] = rows[0]?.n;
  }
  return out;
};

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  await admin.query(
    `insert into catalog.modifier_group (id, tenant_id, code, name) values ($1, $2, 'susu', 'Susu B')`,
    [GROUP_B, I.tenant.B],
  );
  await admin.query(
    `insert into catalog.modifier_option (id, tenant_id, group_id, code, name, price_delta)
     values ($1, $2, $3, 'oat', 'Oat B', 9000)`,
    [OPTION_B, I.tenant.B, GROUP_B],
  );
  await admin.query(
    `insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id) values ($1, $2, $3, $4)`,
    [uuidv7(), I.tenant.B, I.catalogB.americano, GROUP_B],
  );
  await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
    CoreCatalog.bumpVersionOnce(tx, 'modifier_change'),
  );
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 AC5 (catalog-modifier.tenant-isolation)', () => {
  it('outletIdsOfTenant A: hanya outlet A (urut id), tanpa outlet B', async () => {
    expect(await asA((tx) => CoreIam.outletIdsOfTenant(tx))).toEqual(
      [I.outlet.A_SNP, I.outlet.A_KMG].sort(),
    );
  });

  it('bumpVersionOnce A: versi/snapshot/event B tetap; snapshot A tanpa varian & opsi B', async () => {
    const before = await stateB();
    expect(before).toEqual({ v: [{ o: I.outlet.B_SNP, v: 2 }], snaps: [1], events: 1 });
    await asA((tx) => CoreCatalog.bumpVersionOnce(tx, 'modifier_change'));
    expect(await stateB()).toEqual(before);
    const { rows } = await admin.query<{ prices: { variants: object; options: object } }>(
      'select prices from catalog.price_snapshot where tenant_id = $1',
      [I.tenant.A],
    );
    expect(rows).toHaveLength(2);
    for (const { prices } of rows) {
      expect(Object.keys(prices.variants).sort()).toEqual(
        [I.catalogA.medium, I.catalogA.large].sort(),
      );
      expect(prices.options).toEqual({});
    }
  });

  it('4 tabel baru: tanpa withTenant 0 baris; konteks A tidak melihat/mengubah baris B', async () => {
    const before = await countsB();
    expect(Object.values(before).every((n) => (n ?? 0) > 0)).toBe(true); // cegah lulus kosong
    for (const fqn of NEW_TABLES) {
      const { rows } = await h.appPool.query<{ n: number }>(
        `select count(*)::int as n from ${fqn}`,
      );
      expect({ fqn, n: rows[0]?.n }).toEqual({ fqn, n: 0 });
      // nama tabel dari daftar konstan di atas, bukan input
      const seen = await asA((tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from ${sql.raw(fqn)} where tenant_id = ${I.tenant.B}`,
        ),
      );
      expect({ fqn, seen: seen.rows[0]?.n }).toEqual({ fqn, seen: 0 });
    }
    const touched = await asA(async (tx) => [
      (
        await tx.execute(
          sql`update catalog.modifier_option set price_delta = 1 where id = ${OPTION_B}`,
        )
      ).rowCount,
      (await tx.execute(sql`update catalog.modifier_group set name = 'X' where id = ${GROUP_B}`))
        .rowCount,
      (
        await tx.execute(
          sql`update catalog.product_modifier_group set status = 'archived' where group_id = ${GROUP_B}`,
        )
      ).rowCount,
    ]);
    expect(touched).toEqual([0, 0, 0]);
    expect(await countsB()).toEqual(before);
    const { rows } = await admin.query<{ price_delta: string }>(
      'select price_delta from catalog.modifier_option where id = $1',
      [OPTION_B],
    );
    expect(rows[0]?.price_delta).toBe('9000');
    const link = await admin.query<{ status: string }>(
      'select status from catalog.product_modifier_group where group_id = $1',
      [GROUP_B],
    );
    expect(link.rows.map((r) => r.status)).toEqual(['active']);
  });

  it('tanpa withTenant: insert ke 4 tabel baru ditolak RLS (42501)', async () => {
    const rows: Record<string, [string, unknown[]]> = {
      'catalog.modifier_group': [
        'insert into catalog.modifier_group (id, tenant_id, code, name) values ($1, $2, $3, $3)',
        [uuidv7(), I.tenant.A, 'x'],
      ],
      'catalog.modifier_option': [
        'insert into catalog.modifier_option (id, tenant_id, group_id, code, name) values ($1, $2, $3, $4, $4)',
        [uuidv7(), I.tenant.B, GROUP_B, 'y'],
      ],
      'catalog.product_modifier_group': [
        'insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id) values ($1, $2, $3, $4)',
        [uuidv7(), I.tenant.B, I.catalogB.medium, GROUP_B],
      ],
      'catalog.price_snapshot': [
        `insert into catalog.price_snapshot (id, tenant_id, outlet_id, catalog_version, prices)
         values ($1, $2, $3, 99, '{}')`,
        [uuidv7(), I.tenant.A, I.outlet.A_SNP],
      ],
    };
    expect(Object.keys(rows).sort()).toEqual([...NEW_TABLES].sort());
    for (const [fqn, [text, params]] of Object.entries(rows))
      expect({ fqn, state: await sqlState(h.appPool.query(text, params)) }).toEqual({
        fqn,
        state: '42501',
      });
  });
  it('ModifierWriter A: tautkan grup B ke produk A / grup A ke produk B → NOT_FOUND; data & versi B tetap', async () => {
    await seedGroup(admin, I.tenant.A, 'kopi-a', { min: 0 }, [['arabika', 'Arabika', 0]]);
    const before = { state: await stateB(), counts: await countsB() };
    expect(
      await asA((tx) =>
        ModifierWriter.apply(
          tx,
          changes(
            [],
            [
              { productId: I.catalogA.arenLatte, groupCodes: ['susu'] },
              { productId: I.catalogB.americano, groupCodes: ['kopi-a'] },
            ],
          ),
        ),
      ),
    ).toEqual({
      changed: false,
      errors: [
        { code: 'NOT_FOUND', group: 'susu', productId: I.catalogA.arenLatte },
        { code: 'NOT_FOUND', productId: I.catalogB.americano },
      ],
    });
    expect({ state: await stateB(), counts: await countsB() }).toEqual(before);
  });

  it('ModifierWriter A dengan kode grup `susu`/opsi `oat` milik B → NOT_FOUND, data B utuh; modifierGroupsFor A tanpa grup B', async () => {
    const before = { state: await stateB(), counts: await countsB() };
    const apply = (...groups: Parameters<typeof changes>[0]) =>
      asA((tx) => ModifierWriter.apply(tx, changes(groups)));
    expect(
      await apply(group('susu', 'Susu A', [opt('oat', 'Oat A', 1)], { minSelect: 0 })),
    ).toEqual({
      changed: false,
      errors: [{ code: 'NOT_FOUND', group: 'susu' }],
    });
    expect(
      await apply(group('kopi-a', 'kopi-a', [opt('oat', 'Oat A', 1)], { minSelect: 0 })),
    ).toEqual({
      changed: false,
      errors: [{ code: 'NOT_FOUND', group: 'kopi-a', option: 'oat' }],
    });
    expect({ state: await stateB(), counts: await countsB() }).toEqual(before);
    const { rows } = await admin.query<{ tenant_id: string; price_delta: string; name: string }>(
      `select tenant_id, price_delta, name from catalog.modifier_option where code = 'oat'`,
    );
    expect(rows).toEqual([{ tenant_id: I.tenant.B, price_delta: '9000', name: 'Oat B' }]);

    expect(
      await asA((tx) =>
        ModifierWriter.apply(
          tx,
          changes([], [{ productId: I.catalogA.arenLatte, groupCodes: ['kopi-a'] }]),
        ),
      ),
    ).toEqual({ changed: true, errors: [] });
    const map = await asA((tx) =>
      CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium, I.catalogB.medium, I.catalogB.large]),
    );
    expect([...map.keys()]).toEqual([I.catalogA.medium]);
    const groups = map.get(I.catalogA.medium) ?? [];
    expect(
      groups.map((g) => [g.id === GROUP_B, g.code, g.options.map((o) => o.id === OPTION_B)]),
    ).toEqual([[false, 'kopi-a', [false]]]);
    expect({ state: await stateB(), counts: await countsB() }).toEqual(before);
  });
});
