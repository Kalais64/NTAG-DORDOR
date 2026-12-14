// CORE_CATALOG-002 PR 1/2: ekspor menu.csv & modifier.csv (koma/titik koma, BOM, CRLF, escape formula,
// isolasi tenant A/B, izin scope:'tenant' — Mila per-outlet 403, Manager semua-outlet 200).
import { MENU_CSV_COLUMNS, MODIFIER_CSV_COLUMNS, parseCsv } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  I,
  andi,
  brandManager,
  errCode,
  mila,
  rina,
  startCatalogCsvHarness,
} from './catalog-csv-support.js';
import type { CatalogCsvHarness } from './catalog-csv-support.js';
import { seedGroup, seedSusu } from './catalog-modifier-support.js';

let x: CatalogCsvHarness;

beforeAll(async () => {
  x = await startCatalogCsvHarness();
  await seedSusu(x.admin);
  await seedGroup(x.admin, I.tenant.B, 'gula_b', {}, [['manis', 'Manis', 0, { def: true }]]);
});
afterAll(async () => {
  await x.stop();
});

describe('CORE_CATALOG-002 PR 1/2 · ekspor CSV katalog', () => {
  it('GET /catalog/export/menu.csv: BOM + CRLF, koma & titik koma, header BR-02-13, tautan modifier, isolasi tenant', async () => {
    const res = await x.get(rina, '/catalog/export/menu.csv');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="menu.csv"');
    expect(res.body.startsWith('\uFEFF')).toBe(true);
    expect(res.body.includes('\r\n')).toBe(true);
    expect(res.body).not.toContain('Iced Americano');
    const parsed = parseCsv(res.body);
    expect(parsed).toEqual({
      ok: true,
      delimiter: 'comma',
      headers: [...MENU_CSV_COLUMNS],
      rows: [
        {
          rowNumber: 2,
          cells: [
            'AREN-M',
            'Kopi',
            'Aren Palm Latte',
            'Medium',
            '32000',
            'ya',
            'ya',
            'ya',
            'susu',
            '1',
            'active',
          ],
        },
        {
          rowNumber: 3,
          cells: [
            'AREN-L',
            'Kopi',
            'Aren Palm Latte',
            'Large',
            '38000',
            'tidak',
            'ya',
            'ya',
            'susu',
            '1',
            'active',
          ],
        },
      ],
    });

    const semi = await x.get(rina, '/catalog/export/menu.csv?delimiter=semicolon');
    expect(semi.statusCode).toBe(200);
    const parsedSemi = parseCsv(semi.body);
    expect(parsedSemi.ok && parsedSemi.delimiter).toBe('semicolon');

    const resB = await x.get(andi, '/catalog/export/menu.csv');
    expect(resB.statusCode).toBe(200);
    expect(resB.body).toContain('Iced Americano');
    expect(resB.body).not.toContain('Aren Palm Latte');
  });

  it('GET /catalog/export/modifier.csv: kolom BR-02-13, isolasi tenant A/B', async () => {
    const res = await x.get(rina, '/catalog/export/modifier.csv?delimiter=semicolon');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="modifier.csv"');
    const parsed = parseCsv(res.body);
    expect(parsed).toEqual({
      ok: true,
      delimiter: 'semicolon',
      headers: [...MODIFIER_CSV_COLUMNS],
      rows: [
        {
          rowNumber: 2,
          cells: [
            'susu',
            'susu',
            '1',
            '1',
            '1',
            '0',
            'fresh',
            'Fresh Milk',
            '0',
            'ya',
            '1',
            'active',
          ],
        },
        {
          rowNumber: 3,
          cells: [
            'susu',
            'susu',
            '1',
            '1',
            '1',
            '0',
            'oat',
            'Oat Milk',
            '8000',
            'tidak',
            '2',
            'active',
          ],
        },
      ],
    });
    expect(res.body).not.toContain('gula_b');

    const resB = await x.get(andi, '/catalog/export/modifier.csv');
    expect(resB.body).toContain('gula_b');
    expect(resB.body).not.toContain('Oat Milk');
  });

  it('AC4 keamanan: escape formula =HYPERLINK("x"), Mila (Manager SNP saja) → 403, Manager semua-outlet → 200, query asing → 400', async () => {
    await x.admin.query(`update catalog.product set name = $1 where id = $2`, [
      '=HYPERLINK("x")',
      I.catalogA.arenLatte,
    ]);
    try {
      const res = await x.get(rina, '/catalog/export/menu.csv');
      expect(res.body).toContain(`"'=HYPERLINK(""x"")"`);
      const parsed = parseCsv(res.body);
      expect(parsed.ok && parsed.rows[0]?.cells[2]).toBe('=HYPERLINK("x")');
    } finally {
      await x.admin.query(`update catalog.product set name = 'Aren Palm Latte' where id = $1`, [
        I.catalogA.arenLatte,
      ]);
    }

    expect(errCode(await x.get(mila, '/catalog/export/menu.csv'))).toEqual([403, 'FORBIDDEN']);
    expect(errCode(await x.get(mila, '/catalog/export/modifier.csv'))).toEqual([403, 'FORBIDDEN']);
    expect((await x.get(brandManager, '/catalog/export/menu.csv')).statusCode).toBe(200);
    expect(errCode(await x.get(rina, '/catalog/export/menu.csv?delimiter=tab'))).toEqual([
      400,
      'VALIDATION',
    ]);
  });
});
