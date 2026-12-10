// CORE_CATALOG-003 AC2 (`catalog-modifier.validation`, `catalog-modifier.concurrency`) + AC3
// (`catalog-modifier.satisfiable`): validasi keadaan akhir lewat ModifierWriter; galat → data & versi tetap; kunci
// `catalog.write` menyerialkan dua penanda default paralel; grup harus dapat dipenuhi.
import { ModifierChangesSchema } from '@seduhin/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { ModifierWriter } from '../src/modules/core-catalog/application/modifier-writer.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import {
  GROUP_CODE,
  I,
  applyAs,
  changes,
  group,
  inTenant,
  opt,
  seedGroup,
  seedSusu,
  susu,
  trail,
} from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
const A = I.tenant.A;

const rows = async (sql: string, params: unknown[] = [A]) =>
  (await admin.query<Record<string, unknown>>(sql, params)).rows;
const groupRow = (code: string) =>
  rows(
    `select min_select, max_select, max_qty_per_option, status from catalog.modifier_group
      where tenant_id = $1 and code = $2`,
    [A, code],
  );
const options = (code: string) =>
  rows(
    `select o.code, o.status, o.is_default from catalog.modifier_option o
       join catalog.modifier_group g on g.id = o.group_id
      where o.tenant_id = $1 and g.code = $2 order by o.code`,
    [A, code],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  await seedSusu(admin);
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('CORE_CATALOG-003 AC2 (catalog-modifier.validation)', () => {
  it('kode per galat; data, versi, event, audit tetap', async () => {
    const before = {
      trail: await trail(admin, A),
      group: await groupRow('susu'),
      opts: await options('susu'),
    };
    const twoDefaults = susu();
    twoDefaults.options[1] = opt('oat', 'Oat Milk', 8000, { isDefault: true });
    const cases: [ReturnType<typeof susu>, string][] = [
      [susu({ minSelect: -1 }), 'MIN_SELECT_INVALID'],
      [susu({ minSelect: 0, maxSelect: 0 }), 'MAX_SELECT_INVALID'],
      [susu({ minSelect: 2, maxSelect: 1 }), 'MIN_GT_MAX'],
      [susu({ maxQtyPerOption: 0 }), 'MAX_QTY_INVALID'],
      [susu({ maxSelect: 11, maxQtyPerOption: 11 }), 'MAX_QTY_INVALID'],
      [susu({ maxQtyPerOption: 2 }), 'MAX_QTY_INVALID'],
      [twoDefaults, 'DEFAULT_EXCEEDS_MAX'],
      // keadaan akhir menggabungkan opsi lama: Fresh tetap default (tidak disebut), Oat menjadi default
      [
        group('susu', 'Susu', [opt('oat', 'Oat Milk', 8000, { isDefault: true })]),
        'DEFAULT_EXCEEDS_MAX',
      ],
    ];
    for (const [g, code] of cases)
      expect({ code, res: await applyAs(h, A, changes([g])) }).toEqual({
        code,
        res: { changed: false, errors: [{ code, group: 'susu' }] },
      });
    expect({
      trail: await trail(admin, A),
      group: await groupRow('susu'),
      opts: await options('susu'),
    }).toEqual(before);
  });

  it('grup tanpa opsi → ditolak skema; kode ganda → DUPLICATE_CODE; kode tak dikenal → NOT_FOUND; tanpa tulisan', async () => {
    const wire = { name: 'Susu', minSelect: 0, maxSelect: 1, options: [] };
    expect(ModifierChangesSchema.safeParse({ groups: [wire], links: [] }).success).toBe(false);
    const before = await trail(admin, A);
    const dupOpt = group('susu', 'Susu', [
      opt('fresh', 'Fresh Milk', 0),
      opt('fresh', 'Fresh Milk 2', 0),
    ]);
    expect(await applyAs(h, A, changes([susu(), susu()]))).toEqual({
      changed: false,
      errors: [{ code: 'DUPLICATE_CODE', group: 'susu' }],
    });
    expect((await applyAs(h, A, changes([dupOpt]))).errors).toEqual([
      { code: 'DUPLICATE_CODE', group: 'susu', option: 'fresh' },
    ]);
    const unknownOpt = group('susu', 'Susu', [opt('kedelai', 'Soy Milk', 7000)], { minSelect: 0 });
    const unknownGroup = group('sirup', 'Sirup', [opt(null, 'Vanila', 5000)], { minSelect: 0 });
    expect(await applyAs(h, A, changes([unknownOpt, unknownGroup]))).toEqual({
      changed: false,
      errors: [
        { code: 'NOT_FOUND', group: 'susu', option: 'kedelai' },
        { code: 'NOT_FOUND', group: 'sirup' },
      ],
    });
    expect(await trail(admin, A)).toEqual(before);
    expect(await groupRow('sirup')).toEqual([]);
    expect((await options('susu')).map((o) => o.code)).toEqual(['fresh', 'oat']);
  });
});

describe('CORE_CATALOG-003 AC2 (catalog-modifier.concurrency)', () => {
  it('dua transaksi paralel menandai 1 default baru pada grup maks 1 → tepat satu berhasil', async () => {
    const manis = (...options: ReturnType<typeof opt>[]) =>
      group('manis', 'Tingkat Manis', options, { minSelect: 0 });
    const normal = (isDefault: boolean) => opt('normal', 'Normal', 0, { isDefault });
    const less = (isDefault: boolean) => opt('less', 'Less Sugar', 0, { isDefault });
    await seedGroup(admin, A, 'manis', { min: 0 }, [
      ['normal', 'Normal', 0],
      ['less', 'Less Sugar', 0],
    ]);
    // masing-masing hanya menyebut opsinya sendiri; opsi lain tetap dari data lama (dibaca ulang setelah kunci)
    let applied!: () => void;
    let release!: () => void;
    const t1Applied = new Promise<void>((r) => (applied = r));
    const gate = new Promise<void>((r) => (release = r));
    const t1 = inTenant(
      h,
      A,
    )(async (tx) => {
      const res = await ModifierWriter.apply(tx, changes([manis(normal(true))]));
      applied();
      await gate; // tahan commit sampai T2 terbukti menunggu kunci catalog.write
      return res;
    });
    await t1Applied;
    const t2 = applyAs(h, A, changes([manis(less(true))]));
    for (let i = 0; ; i++) {
      const [w] = await rows(
        `select count(*)::int as n from pg_locks l join pg_database d on d.oid = l.database
          where l.locktype = 'advisory' and not l.granted and d.datname = current_database()`,
        [],
      );
      if (w?.n === 1) break;
      if (i > 200) throw new Error('T2 tidak menunggu kunci catalog.write');
      await new Promise((r) => setTimeout(r, 20));
    }
    release();
    expect(await Promise.all([t1, t2])).toEqual([
      { changed: true, errors: [] },
      { changed: false, errors: [{ code: 'DEFAULT_EXCEEDS_MAX', group: 'manis' }] },
    ]);
    expect(await options('manis')).toEqual([
      { code: 'less', status: 'active', is_default: false },
      { code: 'normal', status: 'active', is_default: true },
    ]);
  });
});

describe('CORE_CATALOG-003 AC3 (catalog-modifier.satisfiable)', () => {
  it('kedua opsi Susu diarsipkan saat grup tetap ditautkan → grup archived; aktif lagi bila ada opsi aktif', async () => {
    const archived = (status: 'active' | 'archived') =>
      group('susu', 'Susu', [
        opt('fresh', 'Fresh Milk', 0, { status, sortOrder: 1 }),
        opt('oat', 'Oat Milk', 8000, { status, sortOrder: 2 }),
      ]);
    expect(await applyAs(h, A, changes([archived('archived')]))).toEqual({
      changed: true,
      errors: [],
    });
    expect(await groupRow('susu')).toEqual([
      { min_select: 1, max_select: 1, max_qty_per_option: 1, status: 'archived' },
    ]);
    expect(
      await rows(`select status from catalog.product_modifier_group where tenant_id = $1`),
    ).toEqual([{ status: 'active' }]);
    const map = await inTenant(
      h,
      A,
    )((tx) => CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium]));
    expect(map.get(I.catalogA.medium)).toEqual([]);

    expect(await applyAs(h, A, changes([archived('active')]))).toEqual({
      changed: true,
      errors: [],
    });
    expect((await groupRow('susu'))[0]?.status).toBe('active');
  });

  it('Extra Shot min 2: satu opsi × kuantitas 1 → UNSATISFIABLE; kuantitas 2 atau opsi kedua → diterima', async () => {
    const shot = (maxQtyPerOption: number, extra = false) =>
      group(
        null,
        'Extra Shot',
        [opt(null, 'Espresso', 5000), ...(extra ? [opt(null, 'Decaf', 6000)] : [])],
        { minSelect: 2, maxSelect: 2, maxQtyPerOption },
      );
    const before = await trail(admin, A);
    expect(await applyAs(h, A, changes([shot(1)]))).toEqual({
      changed: false,
      errors: [
        { code: 'MIN_SELECT_UNSATISFIABLE', group: expect.stringMatching(GROUP_CODE) as string },
      ],
    });
    expect(await trail(admin, A)).toEqual(before);
    expect(await applyAs(h, A, changes([shot(2)]))).toEqual({ changed: true, errors: [] });
    expect(await applyAs(h, A, changes([shot(1, true)]))).toEqual({ changed: true, errors: [] });
    expect(
      (
        await rows(
          `select count(*)::int as n from catalog.modifier_group where tenant_id = $1 and name = 'Extra Shot'`,
        )
      )[0],
    ).toEqual({ n: 2 });

    await seedGroup(admin, A, 'shot-b', { min: 2, max: 2 }, [
      ['espresso', 'Espresso', 5000],
      ['decaf', 'Decaf', 6000],
    ]);

    // mengarsipkan satu dari dua opsi (kuantitas 1, min 2) → tidak dapat dipenuhi; opsi pengganti di operasi sama → sah
    const archiveDecaf = group(
      'shot-b',
      'Extra Shot',
      [opt('decaf', 'Decaf', 6000, { status: 'archived' })],
      {
        minSelect: 2,
        maxSelect: 2,
      },
    );
    expect(await applyAs(h, A, changes([archiveDecaf]))).toEqual({
      changed: false,
      errors: [{ code: 'MIN_SELECT_UNSATISFIABLE', group: 'shot-b' }],
    });
    archiveDecaf.options.push(opt(null, 'Ristretto', 6000));
    expect(await applyAs(h, A, changes([archiveDecaf]))).toEqual({ changed: true, errors: [] });
  });
});
