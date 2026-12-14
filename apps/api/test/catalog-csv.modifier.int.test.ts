// CORE_CATALOG-002 PR 2/2: AC3 (impor modifier.csv lewat checkGroupRules + ModifierWriter, tautan dari menu.csv,
// kode galat DEFAULT_EXCEEDS_MAX / MIN_SELECT_UNSATISFIABLE / ARCHIVED_DEFAULT / GROUP_CODE_UNKNOWN / CODE_NOT_FOUND,
// isolasi tenant & Mila 403).
import {
  ApiErrorSchema,
  CatalogImportResponseSchema,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  parseCsv,
  toCsv,
} from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { I, errCode, mila, rina, startCatalogCsvHarness } from './catalog-csv-support.js';
import type { CatalogCsvHarness } from './catalog-csv-support.js';
import { GROUP_CODE, OPTION_CODE, seedGroup } from './catalog-modifier-support.js';

let x: CatalogCsvHarness;

beforeAll(async () => {
  x = await startCatalogCsvHarness();
  await seedGroup(x.admin, I.tenant.B, 'gula_b', {}, [['manis', 'Manis', 0, { def: true }]]);
});
afterAll(async () => {
  await x.stop();
});

const parseErr = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const modCsv = (rows: string[][], delimiter: 'comma' | 'semicolon' = 'comma') =>
  toCsv([MODIFIER_CSV_COLUMNS, ...rows], delimiter);
const menuCsv = (rows: string[][]) => toCsv([MENU_CSV_COLUMNS, ...rows]);

describe('CORE_CATALOG-002 PR 2/2 · impor modifier.csv & tautan (AC3, AC4)', () => {
  it('AC3 catalog-csv.modifier: buat grup Gula (3 opsi, 1 default), tautkan via menu.csv, versi+1 sekali per impor, lepas → archived', async () => {
    const gulaCsv = modCsv(
      [
        ['', 'Gula', '1', '1', '1', '1', '', 'Normal', '0', 'ya', '1', 'active'],
        ['', 'Gula', '1', '1', '1', '1', '', 'Less Sugar', '0', 'tidak', '2', 'active'],
        ['', 'Gula', '1', '1', '1', '1', '', 'Extra Syrup', '3000', 'tidak', '3', 'active'],
      ],
      'semicolon',
    );
    const res = await x.postCsv(rina, '/catalog/import/modifier', gulaCsv);
    expect(res.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(res.json())).toEqual({
      applied: true,
      summary: { created: 3, updated: 0, archived: 0, unchanged: 0 },
    });

    // Versi naik +1 sekali (1→2), 1 price_snapshot per outlet, 2 CatalogChanged@1 (reason: csv_import).
    expect(await x.versions(I.tenant.A)).toEqual({ [I.outlet.A_SNP]: 2, [I.outlet.A_KMG]: 2 });
    expect(await x.snapshots(I.tenant.A)).toHaveLength(2);
    expect(await x.events(I.tenant.A)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ payload: { outletId: I.outlet.A_SNP, reason: 'csv_import' } }),
        expect.objectContaining({ payload: { outletId: I.outlet.A_KMG, reason: 'csv_import' } }),
      ]),
    );

    // Ekspor modifier.csv → kode G… dan O… dibuat server; impor ulang apa adanya → unchanged, versi tetap.
    const expMod = await x.get(rina, '/catalog/export/modifier.csv');
    expect(expMod.statusCode).toBe(200);
    const parsedMod = parseCsv(expMod.body);
    expect(parsedMod.ok).toBe(true);
    if (!parsedMod.ok) return;
    expect(parsedMod.rows).toHaveLength(3);
    const gulaCode = parsedMod.rows[0]?.cells[0] ?? '';
    expect(gulaCode).toMatch(GROUP_CODE);
    for (const r of parsedMod.rows) expect(r.cells[6]).toMatch(OPTION_CODE);

    const unchanged = await x.postCsv(rina, '/catalog/import/modifier', expMod.body);
    expect(unchanged.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(unchanged.json())).toEqual({
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 3 },
    });
    expect(await x.versions(I.tenant.A)).toEqual({ [I.outlet.A_SNP]: 2, [I.outlet.A_KMG]: 2 });

    // Tautkan grup Gula ke Aren Palm Latte via menu.csv → versi +1 sekali (2→3), snapshot v2 memuat options.priceDelta.
    const linkCsv = menuCsv([
      [
        'AREN-M',
        'Kopi',
        'Aren Palm Latte',
        'Medium',
        '32000',
        'ya',
        'ya',
        'ya',
        gulaCode,
        '1',
        'active',
      ],
      [
        'AREN-L',
        'Kopi',
        'Aren Palm Latte',
        'Large',
        '38000',
        'tidak',
        'ya',
        'ya',
        gulaCode,
        '1',
        'active',
      ],
    ]);
    const linkRes = await x.postCsv(rina, '/catalog/import/menu', linkCsv);
    expect(linkRes.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(linkRes.json())).toEqual({
      applied: true,
      summary: { created: 0, updated: 2, archived: 0, unchanged: 0 },
    });
    expect(await x.versions(I.tenant.A)).toEqual({ [I.outlet.A_SNP]: 3, [I.outlet.A_KMG]: 3 });
    const p2 = await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 2));
    expect(Object.values(p2?.options ?? {}).some((o) => o.priceDelta === 3000n)).toBe(true);

    const groupsForLatte = await x.asTenant(I.tenant.A, (tx) =>
      CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium, I.catalogA.large]),
    );
    expect(groupsForLatte.get(I.catalogA.medium)?.map((g) => g.name)).toEqual(['Gula']);
    expect(groupsForLatte.get(I.catalogA.large)?.map((g) => g.name)).toEqual(['Gula']);

    // Audit: modifier_group.update, modifier_option.update, product_modifier_group.update, catalog.import.
    expect((await x.audits(I.tenant.A, 'catalog.modifier_group.update')).length).toBeGreaterThan(0);
    expect((await x.audits(I.tenant.A, 'catalog.modifier_option.update')).length).toBe(3);
    expect(await x.audits(I.tenant.A, 'catalog.product_modifier_group.update')).toHaveLength(1);
    expect(
      (await x.audits(I.tenant.A, 'catalog.import')).map((a) => (a.after as { kind: string }).kind),
    ).toEqual(['modifier', 'menu']);

    // Lepas tautan via menu.csv (modifier_groups kosong) → tautan menjadi archived (bukan DELETE).
    const unlinkCsv = menuCsv([
      ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '32000', 'ya', 'ya', 'ya', '', '1', 'active'],
      [
        'AREN-L',
        'Kopi',
        'Aren Palm Latte',
        'Large',
        '38000',
        'tidak',
        'ya',
        'ya',
        '',
        '1',
        'active',
      ],
    ]);
    expect((await x.postCsv(rina, '/catalog/import/menu', unlinkCsv)).statusCode).toBe(200);
    const { rows: linkRows } = await x.admin.query<{ status: string }>(
      `select status from catalog.product_modifier_group where tenant_id = $1 and product_id = $2`,
      [I.tenant.A, I.catalogA.arenLatte],
    );
    expect(linkRows).toEqual([{ status: 'archived' }]);
  });

  it('AC3 validasi BR-02-3 sama untuk dryRun & apply: DEFAULT_EXCEEDS_MAX, MIN_SELECT_UNSATISFIABLE, ARCHIVED_DEFAULT, GROUP_CODE_UNKNOWN, CODE_NOT_FOUND, Mila 403', async () => {
    const verBefore = await x.versions(I.tenant.A);

    // 1. 2 default dengan maks 1 → DEFAULT_EXCEEDS_MAX (dryRun=true dan false sama persis)
    const twoDefaults = modCsv([
      ['', 'Susu', '1', '1', '1', '1', '', 'Fresh', '0', 'ya', '1', 'active'],
      ['', 'Susu', '1', '1', '1', '1', '', 'Oat', '8000', 'ya', '2', 'active'],
    ]);
    for (const url of ['/catalog/import/modifier?dryRun=true', '/catalog/import/modifier']) {
      const res = await x.postCsv(rina, url, twoDefaults);
      expect(res.statusCode).toBe(422);
      const err = parseErr(res);
      expect(err.code === 'CSV_INVALID' && err.details.errors).toEqual([
        { row: 3, column: 'is_default', code: 'DEFAULT_EXCEEDS_MAX' },
      ]);
    }

    // 2. Extra Shot min 2, max 2, max_qty_per_option 1, satu opsi aktif → MIN_SELECT_UNSATISFIABLE
    const unsat = modCsv([
      ['', 'Extra Shot', '2', '2', '1', '1', '', 'Espresso', '6000', 'tidak', '1', 'active'],
    ]);
    for (const url of ['/catalog/import/modifier?dryRun=true', '/catalog/import/modifier']) {
      const res = await x.postCsv(rina, url, unsat);
      expect(res.statusCode).toBe(422);
      const err = parseErr(res);
      expect(err.code === 'CSV_INVALID' && err.details.errors).toEqual([
        { row: 2, column: 'min_select', code: 'MIN_SELECT_UNSATISFIABLE' },
      ]);
    }

    // 3. Opsi archived + is_default=ya → ARCHIVED_DEFAULT
    const archDef = modCsv([
      ['', 'Topping', '0', '2', '1', '1', '', 'Boba', '5000', 'tidak', '1', 'active'],
      ['', 'Topping', '0', '2', '1', '1', '', 'Jelly', '4000', 'ya', '2', 'archived'],
    ]);
    const resArchDef = await x.postCsv(rina, '/catalog/import/modifier', archDef);
    expect(resArchDef.statusCode).toBe(422);
    const errArchDef = parseErr(resArchDef);
    expect(errArchDef.code === 'CSV_INVALID' && errArchDef.details.errors).toEqual([
      { row: 3, column: 'is_default', code: 'ARCHIVED_DEFAULT' },
    ]);

    // 4. GROUP_FIELDS_MISMATCH + CODE_NOT_FOUND (termasuk kode grup milik tenant B `gula_b`)
    const mismatchAndB = modCsv([
      ['', 'Es', '0', '1', '1', '1', '', 'Normal', '0', 'tidak', '1', 'active'],
      ['', 'Es', '0', '2', '1', '1', '', 'Less', '0', 'tidak', '2', 'active'],
      ['gula_b', 'Gula B', '1', '1', '1', '1', 'manis', 'Manis', '0', 'ya', '1', 'active'],
    ]);
    const resMix = await x.postCsv(rina, '/catalog/import/modifier', mismatchAndB);
    expect(resMix.statusCode).toBe(422);
    const errMix = parseErr(resMix);
    expect(errMix.code === 'CSV_INVALID' && errMix.details.errors).toEqual(
      expect.arrayContaining([
        { row: 3, column: 'max_select', code: 'GROUP_FIELDS_MISMATCH' },
        { row: 4, column: 'group_code', code: 'CODE_NOT_FOUND' },
      ]),
    );

    // 5. menu.csv merujuk kode grup tak dikenal & kode grup tenant B → GROUP_CODE_UNKNOWN
    const badLink = menuCsv([
      [
        'AREN-M',
        'Kopi',
        'Aren Palm Latte',
        'Medium',
        '32000',
        'ya',
        'ya',
        'ya',
        'gula_b',
        '1',
        'active',
      ],
    ]);
    const resBadLink = await x.postCsv(rina, '/catalog/import/menu', badLink);
    expect(resBadLink.statusCode).toBe(422);
    const errBadLink = parseErr(resBadLink);
    expect(errBadLink.code === 'CSV_INVALID' && errBadLink.details.errors).toEqual([
      { row: 2, column: 'modifier_groups', code: 'GROUP_CODE_UNKNOWN' },
    ]);

    // 6. Mila (Manager SNP saja) → 403 FORBIDDEN pada POST /catalog/import/modifier
    expect(errCode(await x.postCsv(mila, '/catalog/import/modifier', unsat))).toEqual([
      403,
      'FORBIDDEN',
    ]);

    // Versi tetap tidak berubah setelah semua penolakan di atas.
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
  });
});
