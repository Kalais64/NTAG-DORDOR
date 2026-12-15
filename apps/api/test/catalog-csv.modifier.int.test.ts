// CORE_CATALOG-002 PR 2/3: AC3 (impor modifier.csv lewat checkGroupRules + ModifierWriter.plan/write, kode galat
// DEFAULT_EXCEEDS_MAX / MIN_SELECT_UNSATISFIABLE / ARCHIVED_DEFAULT / CODE_NOT_FOUND, isolasi tenant & Mila 403);
// PR 3/3: tautan grup dari menu.csv & GROUP_CODE_UNKNOWN.
import { Readable } from 'node:stream';

import {
  ApiErrorSchema,
  CSV_MAX_BYTES,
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

describe('CORE_CATALOG-002 PR 2/3 · impor modifier.csv (AC3, AC4)', () => {
  it('AC3 catalog-csv.modifier: buat grup Gula (3 opsi, 1 default), versi+1 sekali per impor, impor ulang = unchanged', async () => {
    const verB = await x.versions(I.tenant.B);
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

    // Audit: satu per grup & opsi baru (ModifierWriter) + ringkasan catalog.import; impor ulang tanpa audit.
    expect(await x.audits(I.tenant.A, 'catalog.modifier_group.update')).toHaveLength(1);
    expect(await x.audits(I.tenant.A, 'catalog.modifier_option.update')).toHaveLength(3);
    const imports = await x.audits(I.tenant.A, 'catalog.import');
    expect(imports.map((a) => a.after)).toEqual([
      {
        kind: 'modifier',
        summary: { created: 3, updated: 0, archived: 0, unchanged: 0 },
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      },
    ]);

    // Ubah harga 1 opsi + arsipkan 1 opsi (dari berkas ekspor) → updated 1, archived 1; Rupiah bigint tanpa pecahan.
    const edited = parsedMod.rows.map((r) => [...r.cells]);
    const [r1, r2] = [edited[1], edited[2]];
    if (!r1 || !r2) throw new Error('baris ekspor kurang');
    r2[8] = 'Rp 3.500';
    r1[11] = 'archived';
    const upd = await x.postCsv(rina, '/catalog/import/modifier', modCsv(edited));
    expect(CatalogImportResponseSchema.parse(upd.json())).toEqual({
      applied: true,
      summary: { created: 0, updated: 1, archived: 1, unchanged: 1 },
    });
    const { rows: priced } = await x.admin.query<{ price_delta: string }>(
      `select price_delta::text from catalog.modifier_option where tenant_id = $1 and code = $2`,
      [I.tenant.A, r2[6]],
    );
    expect(priced).toEqual([{ price_delta: '3500' }]);
    expect(await x.audits(I.tenant.A, 'catalog.modifier_option.archive')).toHaveLength(1);
    expect(await x.versions(I.tenant.A)).toEqual({ [I.outlet.A_SNP]: 3, [I.outlet.A_KMG]: 3 });
    // Tenant B tidak tersentuh impor tenant A.
    expect(await x.versions(I.tenant.B)).toEqual(verB);
  });

  it('AC3 validasi BR-02-3 sama untuk dryRun & apply: DEFAULT_EXCEEDS_MAX, MIN_SELECT_UNSATISFIABLE, ARCHIVED_DEFAULT, CODE_NOT_FOUND, Mila 403', async () => {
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

    // 5. Mila (Manager SNP saja) → 403 FORBIDDEN pada POST /catalog/import/modifier
    expect(errCode(await x.postCsv(mila, '/catalog/import/modifier', unsat))).toEqual([
      403,
      'FORBIDDEN',
    ]);

    // Versi tetap tidak berubah setelah semua penolakan di atas.
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
  });

  it('galat ModifierWriter.plan dipetakan ke baris & kolom asal (dryRun = apply), versi tetap', async () => {
    await seedGroup(x.admin, I.tenant.A, 'es_a', { min: 0 }, [['normal', 'Normal', 0]]);
    const verBefore = await x.versions(I.tenant.A);
    const badCodes = modCsv([
      ['', 'Baru', '0', '1', '1', '1', 'opsi_x', 'Opsi', '0', 'tidak', '1', 'active'],
      ['es_a', 'Es', '0', '1', '1', '1', 'normal', 'Normal', '0', 'tidak', '1', 'active'],
      ['es_a', 'Es', '0', '1', '1', '1', 'normal', 'Normal 2', '0', 'tidak', '2', 'active'],
      ['es_a', 'Es', '0', '1', '1', '1', 'tak_ada', 'X', '0', 'tidak', '3', 'active'],
    ]);
    for (const url of ['/catalog/import/modifier?dryRun=true', '/catalog/import/modifier']) {
      const res = await x.postCsv(rina, url, badCodes);
      expect(res.statusCode).toBe(422);
      const err = parseErr(res);
      expect(err.code === 'CSV_INVALID' && err.details.errors).toEqual([
        { row: 2, column: 'option_code', code: 'CODE_NOT_FOUND' },
        { row: 4, column: 'option_code', code: 'DUPLICATE_CODE' },
        { row: 5, column: 'option_code', code: 'CODE_NOT_FOUND' },
      ]);
    }
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
  });

  it('baris yang semua selnya kosong (sisa Excel ;;;;) dilewati, nomor baris galat tetap fisik', async () => {
    const empty = MODIFIER_CSV_COLUMNS.map(() => '');
    const row = ['', 'Kosong Uji', '0', '1', '1', '1', '', 'Satu', '0', 'tidak', '1', 'active'];
    const withBlanks = `${modCsv([empty, row, empty], 'semicolon')}\r\n  \r\n`;
    expect(withBlanks).toContain(';;;;;;;;;;;');
    const res = await x.postCsv(rina, '/catalog/import/modifier?dryRun=true', withBlanks);
    expect(res.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(res.json()).summary.created).toBe(1);

    const badAfterBlank = modCsv([empty, ['', 'Kosong Uji', '0', '1', '1', '1', '', 'Satu', 'x']]);
    const bad = await x.postCsv(rina, '/catalog/import/modifier?dryRun=true', badAfterBlank);
    const err = parseErr(bad);
    expect(err.code === 'CSV_INVALID' && err.details.errors).toEqual([
      { row: 3, column: 'row', code: 'ROW_MALFORMED' },
    ]);
  });

  it('body text/csv di-stream tanpa content-length >1 MiB → 413 CSV_TOO_LARGE (parser create-app)', async () => {
    const chunk = Buffer.alloc(64 * 1024, 'a');
    const chunks = Math.ceil(CSV_MAX_BYTES / chunk.length) + 1;
    // light-my-request tidak mengisi content-length untuk payload stream → batas dicek saat menghitung chunk.
    const res = await x.postCsv(
      rina,
      '/catalog/import/modifier?dryRun=true',
      Readable.from(Array.from({ length: chunks }, () => chunk)),
    );
    expect(errCode(res)).toEqual([413, 'CSV_TOO_LARGE']);
  });
  it('AC3 tautan grup via menu.csv (PR 3/3): versi +1 sekali, snapshot memuat priceDelta, ulang = unchanged, lepas → archived, GROUP_CODE_UNKNOWN', async () => {
    const expMod = parseCsv((await x.get(rina, '/catalog/export/modifier.csv')).body);
    if (!expMod.ok) throw new Error('ekspor modifier.csv tidak sah');
    const gulaCode = expMod.rows.find((r) => r.cells[1] === 'Gula')?.cells[0] ?? '';
    expect(gulaCode).toMatch(GROUP_CODE);
    const v0 = (await x.versions(I.tenant.A))[I.outlet.A_SNP] ?? 1;
    const aren = (groups: string) =>
      menuCsv([
        [
          'AREN-M',
          'Kopi',
          'Aren Palm Latte',
          'Medium',
          '32000',
          'ya',
          'ya',
          'ya',
          groups,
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
          groups,
          '1',
          'active',
        ],
      ]);

    const linkRes = await x.postCsv(rina, '/catalog/import/menu', aren(gulaCode));
    expect(CatalogImportResponseSchema.parse(linkRes.json())).toEqual({
      applied: true,
      summary: { created: 0, updated: 2, archived: 0, unchanged: 0 },
    });
    expect(await x.versions(I.tenant.A)).toEqual({
      [I.outlet.A_SNP]: v0 + 1,
      [I.outlet.A_KMG]: v0 + 1,
    });
    const snap = await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, v0));
    expect(Object.values(snap?.options ?? {}).some((o) => o.priceDelta === 3500n)).toBe(true);
    const groupsFor = await x.asTenant(I.tenant.A, (tx) =>
      CoreCatalog.modifierGroupsFor(tx, [I.catalogA.medium, I.catalogA.large]),
    );
    expect(groupsFor.get(I.catalogA.medium)?.map((g) => g.name)).toEqual(['Gula']);
    expect(groupsFor.get(I.catalogA.large)?.map((g) => g.name)).toEqual(['Gula']);
    expect(await x.audits(I.tenant.A, 'catalog.product_modifier_group.update')).toHaveLength(1);
    const kinds = (await x.audits(I.tenant.A, 'catalog.import')).map(
      (a) => (a.after as { kind: string }).kind,
    );
    expect(kinds.at(-1)).toBe('menu');

    // Impor ulang berkas yang sama → unchanged, versi tetap.
    const again = await x.postCsv(rina, '/catalog/import/menu', aren(gulaCode));
    expect(CatalogImportResponseSchema.parse(again.json())).toEqual({
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 2 },
    });
    expect((await x.versions(I.tenant.A))[I.outlet.A_SNP]).toBe(v0 + 1);

    // Lepas tautan (modifier_groups kosong) → tautan archived (bukan DELETE).
    expect((await x.postCsv(rina, '/catalog/import/menu', aren(''))).statusCode).toBe(200);
    const { rows: linkRows } = await x.admin.query<{ status: string }>(
      `select status from catalog.product_modifier_group where tenant_id = $1 and product_id = $2`,
      [I.tenant.A, I.catalogA.arenLatte],
    );
    expect(linkRows).toEqual([{ status: 'archived' }]);

    // Kode grup tenant B (`gula_b`) / tak dikenal → GROUP_CODE_UNKNOWN, tanpa tulisan.
    const verBefore = await x.versions(I.tenant.A);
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
    const resBad = await x.postCsv(rina, '/catalog/import/menu', badLink);
    expect(resBad.statusCode).toBe(422);
    const errBad = parseErr(resBad);
    expect(errBad.code === 'CSV_INVALID' && errBad.details.errors).toEqual([
      { row: 2, column: 'modifier_groups', code: 'GROUP_CODE_UNKNOWN' },
    ]);
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
  });
});
