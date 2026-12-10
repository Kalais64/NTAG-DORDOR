// CORE_CATALOG-003 AC1 (`catalog-modifier.create`): ModifierWriter membuat grup Susu + opsi + tautan ke Aren Palm
// Latte; `modifierGroupsFor` sama untuk kedua varian; versi SNP & KMG +1, 2 CatalogChanged@1, audit; ulang = no-op.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import {
  I,
  applyAs,
  audits,
  changes,
  inTenant,
  opt,
  susu,
  trail,
} from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
const A = () => I.tenant.A;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 AC1 (catalog-modifier.create)', () => {
  const create = changes([susu()], [{ productId: I.catalogA.arenLatte, groupCodes: ['susu'] }]);

  it('grup Susu tersimpan & ditautkan; modifierGroupsFor sama untuk Medium & Large', async () => {
    expect(await trail(admin, A())).toMatchObject({ versions: null, events: 0, audits: 0 });
    expect(await applyAs(h, A(), create)).toEqual({ changed: true, errors: [] });

    const map = await inTenant(
      h,
      A(),
    )((tx) => CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium, I.catalogA.large]));
    const expected = [
      {
        id: expect.any(String) as string,
        code: 'susu',
        name: 'Susu',
        minSelect: 1,
        maxSelect: 1,
        maxQtyPerOption: 1,
        options: [
          {
            id: expect.any(String) as string,
            code: 'fresh',
            name: 'Fresh Milk',
            priceDelta: 0n,
            isDefault: true,
          },
          {
            id: expect.any(String) as string,
            code: 'oat',
            name: 'Oat Milk',
            priceDelta: 8000n,
            isDefault: false,
          },
        ],
      },
    ];
    expect(map.get(I.catalogA.medium)).toEqual(expected);
    expect(map.get(I.catalogA.large)).toEqual(map.get(I.catalogA.medium));
  });

  it('versi SNP & KMG +1, dua CatalogChanged@1 modifier_change, audit grup + 2 opsi + tautan produk', async () => {
    expect(await trail(admin, A())).toEqual({
      versions: { [I.outlet.A_SNP]: 2, [I.outlet.A_KMG]: 2 },
      snaps: 2,
      events: 2,
      audits: 4,
    });
    const { rows } = await admin.query<{ outlet_id: string; payload: unknown }>(
      `select outlet_id, payload from platform.outbox_event where tenant_id = $1 and type = 'CatalogChanged' order by outlet_id`,
      [A()],
    );
    expect(rows).toEqual(
      [I.outlet.A_SNP, I.outlet.A_KMG]
        .sort()
        .map((o) => ({ outlet_id: o, payload: { outletId: o, reason: 'modifier_change' } })),
    );
    const [g] = await audits(admin, A(), 'catalog.modifier_group.update');
    expect(g).toMatchObject({
      before: null,
      after: {
        code: 'susu',
        name: 'Susu',
        minSelect: 1,
        maxSelect: 1,
        maxQtyPerOption: 1,
        status: 'active',
      },
    });
    expect(
      (await audits(admin, A(), 'catalog.modifier_option.update')).map((a) => a.after),
    ).toEqual([
      {
        code: 'fresh',
        name: 'Fresh Milk',
        priceDelta: 0,
        isDefault: true,
        sortOrder: 1,
        status: 'active',
      },
      {
        code: 'oat',
        name: 'Oat Milk',
        priceDelta: 8000,
        isDefault: false,
        sortOrder: 2,
        status: 'active',
      },
    ]);
    expect(await audits(admin, A(), 'catalog.product_modifier_group.update')).toEqual([
      { entity_id: I.catalogA.arenLatte, before: { groups: [] }, after: { groups: ['susu'] } },
    ]);
  });

  it('operasi yang sama diulang: tanpa perubahan → tanpa versi/event/audit', async () => {
    const before = await trail(admin, A());
    expect(await applyAs(h, A(), create)).toEqual({ changed: false, errors: [] });
    expect(await trail(admin, A())).toEqual(before);
  });

  it('ubah harga opsi: versi +1, audit before/after; grup tanpa kode → kode otomatis dari nama', async () => {
    const before = await trail(admin, A());
    const pricier = susu();
    pricier.options[1] = opt('oat', 'Oat Milk', 9000, { sortOrder: 2 });
    expect(await applyAs(h, A(), changes([pricier]))).toEqual({ changed: true, errors: [] });
    const upd = await audits(admin, A(), 'catalog.modifier_option.update');
    expect(upd.at(-1)).toMatchObject({ before: { priceDelta: 8000 }, after: { priceDelta: 9000 } });
    expect(await trail(admin, A())).toMatchObject({
      versions: { [I.outlet.A_SNP]: 3, [I.outlet.A_KMG]: 3 },
      events: (before?.events ?? 0) + 2,
    });

    const topping = {
      name: 'Topping Kopi',
      minSelect: 0,
      maxSelect: 1,
      maxQtyPerOption: 1,
      sortOrder: 0,
      options: [
        {
          name: 'Gula Aren',
          priceDelta: 3000n,
          isDefault: false,
          sortOrder: 0,
          status: 'active' as const,
        },
      ],
    };
    expect(await applyAs(h, A(), changes([topping, topping]))).toEqual({
      changed: true,
      errors: [],
    });
    const { rows } = await admin.query<{ code: string; opts: string[] }>(
      `select g.code, array_agg(o.code) as opts from catalog.modifier_group g
         join catalog.modifier_option o on o.group_id = g.id
        where g.tenant_id = $1 and g.name = 'Topping Kopi' group by g.code order by g.code`,
      [A()],
    );
    expect(rows).toEqual([
      { code: 'topping-kopi', opts: ['gula-aren'] },
      { code: 'topping-kopi-2', opts: ['gula-aren'] },
    ]);
  });
});
