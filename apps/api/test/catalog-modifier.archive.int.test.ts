// CORE_CATALOG-003 AC4 bagian 2 (`catalog-modifier.archive`): mengarsipkan opsi default lewat ModifierWriter (baris
// tetap, `is_default` false, versi +1, snapshot versi lama memuat harga opsi), `app` tanpa DELETE, ARCHIVED_DEFAULT,
// melepas/menautkan lagi grup produk (tautan `archived` lalu baris lama `active`).
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import {
  I,
  applyAs,
  seedModifiers,
  audits,
  changes,
  group,
  inTenant,
  opt,
  trail,
} from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
const A = I.tenant.A;
const LATTE = I.catalogA.arenLatte;

const susu = (oat: Partial<ReturnType<typeof opt>>, fresh: Partial<ReturnType<typeof opt>> = {}) =>
  group('susu', 'Susu', [
    opt('fresh', 'Fresh Milk', 0, { sortOrder: 1, ...fresh }),
    opt('oat', 'Oat Milk', 8000, { sortOrder: 2, ...oat }),
  ]);
const version = async () => (await trail(admin, A))?.versions?.[I.outlet.A_SNP];
const groupsOfMedium = async () =>
  (await inTenant(h, A)((tx) => CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium]))).get(
    I.catalogA.medium,
  );
const links = async () =>
  (
    await admin.query<{ id: string; status: string }>(
      'select id, status from catalog.product_modifier_group where tenant_id = $1 and product_id = $2',
      [A, LATTE],
    )
  ).rows;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  await seedModifiers(
    h,
    A,
    changes([susu({ isDefault: true })], [{ productId: LATTE, groupCodes: ['susu'] }]),
  );
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 AC4 bagian 2 (catalog-modifier.archive)', () => {
  it('Oat default diarsipkan: baris tetap (archived, bukan default), versi +1, snapshot versi lama memuat Oat 8.000 active', async () => {
    const v = await version();
    expect(v).toBe(2);
    expect(await applyAs(h, A, changes([susu({ status: 'archived' })]))).toEqual({
      changed: true,
      errors: [],
    });
    expect(await version()).toBe(3);
    const { rows } = await admin.query<{ id: string; status: string; is_default: boolean }>(
      `select id, status, is_default from catalog.modifier_option where tenant_id = $1 and code = 'oat'`,
      [A],
    );
    expect(rows).toEqual([
      { id: expect.any(String) as string, status: 'archived', is_default: false },
    ]);
    const oatId = rows[0]?.id ?? '';
    const snap = await admin.query<{ prices: { options: Record<string, unknown> } }>(
      'select prices from catalog.price_snapshot where tenant_id = $1 and outlet_id = $2 and catalog_version = $3',
      [A, I.outlet.A_SNP, v],
    );
    expect(snap.rows[0]?.prices.options[oatId]).toEqual({
      priceDelta: 8000,
      name: 'Oat Milk',
      status: 'active',
    });
    expect(await audits(admin, A, 'catalog.modifier_option.archive')).toEqual([
      {
        entity_id: oatId,
        before: expect.objectContaining({
          code: 'oat',
          isDefault: true,
          status: 'active',
          priceDelta: 8000,
        }) as unknown,
        after: expect.objectContaining({
          code: 'oat',
          isDefault: false,
          status: 'archived',
        }) as unknown,
      },
    ]);
    expect((await groupsOfMedium())?.[0]?.options.map((o) => o.code)).toEqual(['fresh']);
  });

  it('app DELETE modifier_option/modifier_group/product_modifier_group → ditolak (42501)', async () => {
    for (const t of ['modifier_option', 'modifier_group', 'product_modifier_group'])
      expect({
        t,
        state: await sqlState(
          inTenant(h, A)((tx) => tx.execute(sql`delete from ${sql.raw(`catalog.${t}`)}`)),
        ),
      }).toEqual({ t, state: '42501' });
  });

  it('opsi archived + isDefault dalam satu operasi → ARCHIVED_DEFAULT, tanpa tulisan', async () => {
    const before = await trail(admin, A);
    expect(
      await applyAs(
        h,
        A,
        changes([susu({ status: 'archived' }, { status: 'archived', isDefault: true })]),
      ),
    ).toEqual({
      changed: false,
      errors: [{ code: 'ARCHIVED_DEFAULT', group: 'susu', option: 'fresh' }],
    });
    expect(await trail(admin, A)).toEqual(before);
  });

  it('grup Susu dilepas: tautan archived (baris tetap), versi +1, audit; ditautkan lagi → tautan lama active', async () => {
    const [link] = await links();
    const v = await version();
    expect(await applyAs(h, A, changes([], [{ productId: LATTE, groupCodes: [] }]))).toEqual({
      changed: true,
      errors: [],
    });
    expect(await links()).toEqual([{ id: link?.id, status: 'archived' }]);
    expect(await version()).toBe((v ?? 0) + 1);
    expect(await groupsOfMedium()).toEqual([]);
    expect((await audits(admin, A, 'catalog.product_modifier_group.update')).at(-1)).toEqual({
      entity_id: LATTE,
      before: { groups: ['susu'] },
      after: { groups: [] },
    });

    expect(await applyAs(h, A, changes([], [{ productId: LATTE, groupCodes: ['susu'] }]))).toEqual({
      changed: true,
      errors: [],
    });
    expect(await links()).toEqual([{ id: link?.id, status: 'active' }]);
    expect((await groupsOfMedium())?.map((g) => g.code)).toEqual(['susu']);
    expect(await version()).toBe((v ?? 0) + 2);
  });
});
