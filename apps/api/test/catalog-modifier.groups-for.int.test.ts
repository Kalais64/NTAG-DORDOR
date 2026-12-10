// CORE_CATALOG-003 `CoreCatalog.modifierGroupsFor` (dipakai AC1/AC3/AC4/AC5): grup per varian = grup produknya, hanya
// tautan/grup/opsi `active`, urut tampil; varian tak dikenal / milik tenant B tidak muncul, grup B tidak dimuat.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
let h: Harness;
let admin: pg.Client;

/** Baris modifier (superuser); mengembalikan ID grup. */
async function seedGroup(
  tenant: string,
  code: string,
  g: { status?: string; sort?: number },
  options: [
    code: string,
    delta: number,
    opts?: { status?: string; sort?: number; def?: boolean },
  ][],
  links: [productId: string, sort: number, status?: string][],
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into catalog.modifier_group (id, tenant_id, code, name, min_select, max_select, sort_order, status)
     values ($1, $2, $3, $3, 0, 2, $4, $5)`,
    [id, tenant, code, g.sort ?? 0, g.status ?? 'active'],
  );
  for (const [oc, delta, o = {}] of options)
    await admin.query(
      `insert into catalog.modifier_option (id, tenant_id, group_id, code, name, price_delta, is_default, sort_order, status)
       values ($1, $2, $3, $4, $4, $5, $6, $7, $8)`,
      [uuidv7(), tenant, id, oc, delta, o.def ?? false, o.sort ?? 0, o.status ?? 'active'],
    );
  for (const [productId, sort, status = 'active'] of links)
    await admin.query(
      `insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id, sort_order, status)
       values ($1, $2, $3, $4, $5, $6)`,
      [uuidv7(), tenant, productId, id, sort, status],
    );
  return id;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  const latte = I.catalogA.arenLatte;
  await seedGroup(
    I.tenant.A,
    'susu',
    { sort: 9 },
    [
      ['oat', 8000, { sort: 2 }],
      ['fresh', 0, { sort: 1, def: true }],
      ['soy', 7000, { sort: 0, status: 'archived' }],
    ],
    [[latte, 0]],
  );
  await seedGroup(I.tenant.A, 'topping', {}, [['boba', 5000]], [[latte, 1]]);
  await seedGroup(
    I.tenant.A,
    'lama',
    { status: 'archived' },
    [['x', 1, { status: 'archived' }]],
    [[latte, 2]],
  );
  await seedGroup(I.tenant.A, 'lepas', {}, [['y', 1]], [[latte, 3, 'archived']]);
  await seedGroup(I.tenant.B, 'susu-b', {}, [['oat', 9000]], [[I.catalogB.americano, 0]]);
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 modifierGroupsFor', () => {
  it('kedua varian Aren Palm Latte: grup & opsi active, urut sort_order tautan lalu opsi; B dan non-UUID tidak muncul', async () => {
    const map = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      CoreCatalog.modifierGroupsFor(tx, [
        I.catalogA.medium,
        I.catalogA.large,
        I.catalogA.medium,
        I.catalogB.medium,
        'bukan-uuid',
      ]),
    );
    expect([...map.keys()].sort()).toEqual([I.catalogA.medium, I.catalogA.large].sort());
    const view = (variantId: string) =>
      map
        .get(variantId)
        ?.map((g) => [g.code, g.minSelect, g.maxSelect, g.maxQtyPerOption, g.options]);
    const expected = [
      [
        'susu',
        0,
        2,
        1,
        [
          {
            id: expect.any(String) as string,
            code: 'fresh',
            name: 'fresh',
            priceDelta: 0n,
            isDefault: true,
          },
          {
            id: expect.any(String) as string,
            code: 'oat',
            name: 'oat',
            priceDelta: 8000n,
            isDefault: false,
          },
        ],
      ],
      [
        'topping',
        0,
        2,
        1,
        [
          {
            id: expect.any(String) as string,
            code: 'boba',
            name: 'boba',
            priceDelta: 5000n,
            isDefault: false,
          },
        ],
      ],
    ];
    expect(view(I.catalogA.medium)).toEqual(expected);
    expect(view(I.catalogA.large)).toEqual(expected);
  });

  it('isolasi: konteks B hanya grup B; daftar kosong → Map kosong', async () => {
    const b = await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
      CoreCatalog.modifierGroupsFor(tx, [I.catalogB.medium, I.catalogA.medium]),
    );
    expect([...b.keys()]).toEqual([I.catalogB.medium]);
    expect(b.get(I.catalogB.medium)?.map((g) => g.code)).toEqual(['susu-b']);
    const empty = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      CoreCatalog.modifierGroupsFor(tx, []),
    );
    expect(empty.size).toBe(0);
  });
});
