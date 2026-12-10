// CORE_CATALOG-003 AC1 (`catalog-modifier.create`): ModifierWriter membuat grup Susu + opsi (kode buatan server) lalu
// menautkannya ke Aren Palm Latte dalam satu transaksi; `modifierGroupsFor` sama untuk kedua varian; versi SNP & KMG
// +1, 2 CatalogChanged@1, audit; ulang = no-op.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ModifierWriter } from '../src/modules/core-catalog/application/modifier-writer.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import {
  GROUP_CODE,
  I,
  OPTION_CODE,
  applyAs,
  group,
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

/** Kode buatan server dari baris Susu: grup + opsi menurut nama. */
let codes = { susu: '', fresh: '', oat: '' };
/** Susu berkode buatan server (untuk operasi ulang/ubah). */
const susuNow = (oatDelta = 8000) =>
  group(codes.susu, 'Susu', [
    opt(codes.fresh, 'Fresh Milk', 0, { isDefault: true, sortOrder: 1 }),
    opt(codes.oat, 'Oat Milk', oatDelta, { sortOrder: 2 }),
  ]);
const link = () => [{ productId: I.catalogA.arenLatte, groupCodes: [codes.susu] }];

describe('CORE_CATALOG-003 AC1 (catalog-modifier.create)', () => {
  it('grup Susu tersimpan & ditautkan; modifierGroupsFor sama untuk Medium & Large', async () => {
    expect(await trail(admin, A())).toMatchObject({ versions: null, events: 0, audits: 0 });
    const res = await inTenant(
      h,
      A(),
    )(async (tx) => {
      const created = await ModifierWriter.apply(tx, changes([susu({}, true)]));
      const g = await tx.execute<{ code: string }>(
        sql`select code from catalog.modifier_group where name = 'Susu'`,
      );
      const o = await tx.execute<{ name: string; code: string }>(
        sql`select name, code from catalog.modifier_option`,
      );
      const by = Object.fromEntries(o.rows.map((r) => [r.name, r.code]));
      codes = {
        susu: g.rows[0]?.code ?? '',
        fresh: by['Fresh Milk'] ?? '',
        oat: by['Oat Milk'] ?? '',
      };
      return [created, await ModifierWriter.apply(tx, changes([], link()))];
    });
    expect(res).toEqual([
      { changed: true, errors: [] },
      { changed: true, errors: [] },
    ]);
    expect(codes.susu).toMatch(GROUP_CODE);
    expect([codes.fresh, codes.oat]).toEqual([
      expect.stringMatching(OPTION_CODE),
      expect.stringMatching(OPTION_CODE),
    ]);
    expect(codes.fresh).not.toBe(codes.oat);

    const map = await inTenant(
      h,
      A(),
    )((tx) => CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium, I.catalogA.large]));
    const expected = [
      {
        id: expect.any(String) as string,
        code: codes.susu,
        name: 'Susu',
        minSelect: 1,
        maxSelect: 1,
        maxQtyPerOption: 1,
        options: [
          {
            id: expect.any(String) as string,
            code: codes.fresh,
            name: 'Fresh Milk',
            priceDelta: 0n,
            isDefault: true,
          },
          {
            id: expect.any(String) as string,
            code: codes.oat,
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
        code: codes.susu,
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
        code: codes.fresh,
        name: 'Fresh Milk',
        priceDelta: 0,
        isDefault: true,
        sortOrder: 1,
        status: 'active',
      },
      {
        code: codes.oat,
        name: 'Oat Milk',
        priceDelta: 8000,
        isDefault: false,
        sortOrder: 2,
        status: 'active',
      },
    ]);
    expect(await audits(admin, A(), 'catalog.product_modifier_group.update')).toEqual([
      { entity_id: I.catalogA.arenLatte, before: { groups: [] }, after: { groups: [codes.susu] } },
    ]);
  });

  it('operasi yang sama diulang: tanpa perubahan → tanpa versi/event/audit', async () => {
    const before = await trail(admin, A());
    expect(await applyAs(h, A(), changes([susuNow()], link()))).toEqual({
      changed: false,
      errors: [],
    });
    expect(await trail(admin, A())).toEqual(before);
  });

  it('ubah harga opsi: versi +1, audit before/after; dua grup baru bernama sama → dua kode buatan server', async () => {
    const before = await trail(admin, A());
    expect(await applyAs(h, A(), changes([susuNow(9000)]))).toEqual({ changed: true, errors: [] });
    const upd = await audits(admin, A(), 'catalog.modifier_option.update');
    expect(upd.at(-1)).toMatchObject({ before: { priceDelta: 8000 }, after: { priceDelta: 9000 } });
    expect(await trail(admin, A())).toMatchObject({
      versions: { [I.outlet.A_SNP]: 3, [I.outlet.A_KMG]: 3 },
      events: (before?.events ?? 0) + 2,
    });

    const topping = group(null, 'Topping Kopi', [opt(null, 'Gula Aren', 3000)], { minSelect: 0 });
    expect(await applyAs(h, A(), changes([topping, topping]))).toEqual({
      changed: true,
      errors: [],
    });
    const { rows } = await admin.query<{ code: string; opts: string[] }>(
      `select g.code, array_agg(o.code) as opts from catalog.modifier_group g
         join catalog.modifier_option o on o.group_id = g.id
        where g.tenant_id = $1 and g.name = 'Topping Kopi' group by g.code`,
      [A()],
    );
    expect(rows).toEqual([
      {
        code: expect.stringMatching(GROUP_CODE) as string,
        opts: [expect.stringMatching(OPTION_CODE)],
      },
      {
        code: expect.stringMatching(GROUP_CODE) as string,
        opts: [expect.stringMatching(OPTION_CODE)],
      },
    ]);
    expect(rows[0]?.code).not.toBe(rows[1]?.code);
  });
});
