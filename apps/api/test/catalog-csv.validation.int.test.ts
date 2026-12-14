// CORE_CATALOG-002 AC2 (`catalog-csv.validation`): validasi seluruh file → 422 tanpa tulisan; header 400; ukuran 413; dryRun.
import {
  ApiErrorSchema,
  CSV_IMPORT_MAX_BYTES,
  CSV_IMPORT_MAX_ROWS,
  MENU_CSV_COLUMNS,
} from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  col,
  errorOf,
  I,
  menuRow,
  rina,
  rowsOf,
  rowsToCsv,
  startCsvHarness,
  summaryOf,
  trailOf,
} from './catalog-csv-support.js';
import type { CsvHarness } from './catalog-csv-support.js';

let x: CsvHarness;
let exported: string[][];
beforeAll(async () => {
  x = await startCsvHarness();
  exported = rowsOf((await x.exportMenu(rina)).body);
});
afterAll(async () => {
  await x.stop();
});

const untouched = async () => {
  expect(await trailOf(x.admin, I.tenant.A)).toEqual({
    versions: null,
    snaps: 0,
    events: 0,
    audits: 0,
  });
  const { rows } = await x.admin.query<{ base_price: string }>(
    `select base_price::text from catalog.variant where tenant_id = $1 order by sku`,
    [I.tenant.A],
  );
  expect(rows.map((r) => r.base_price)).toEqual(['38000', '32000']);
};
const copy = () => exported.map((r) => [...r]);

describe('CORE_CATALOG-002 AC2 (catalog-csv.validation)', () => {
  it('1 perubahan valid + harga 32.5 + sku tak dikenal + kolom produk beda → 422 dengan 3 galat, tanpa tulisan', async () => {
    const rows = copy();
    const large = rows.find((r) => r[col('sku')] === 'AREN-L');
    if (large) large[col('base_price')] = '39000'; // perubahan valid
    rows.push(
      menuRow('Kopi', 'Aren Palm Latte', 'Jumbo', '45000', {
        is_default_variant: 'tidak',
        taxable: 'tidak',
      }),
    ); // baris 4
    rows.push(menuRow('Kopi', 'Es Teh', 'Manis', '32.5')); // baris 5
    rows.push(menuRow('Kopi', 'Aren Palm Latte', 'XL', '40000', { sku: 'NOPE-1' })); // baris 6
    const res = await x.importMenu(rina, rowsToCsv(rows));
    expect(errorOf(res)).toEqual([422, 'CSV_INVALID']);
    const e = ApiErrorSchema.parse(res.json());
    expect(e.code === 'CSV_INVALID' && e.details).toEqual({
      total: 3,
      errors: [
        { row: 4, column: 'taxable', code: 'PRODUCT_FIELDS_MISMATCH' },
        { row: 5, column: 'base_price', code: 'PRICE_INVALID' },
        { row: 6, column: 'sku', code: 'SKU_NOT_FOUND' },
      ],
    });
    await untouched();
  });

  it('dryRun file yang sama → 422 juga; dryRun file valid → 200 ringkasan tanpa tulisan', async () => {
    const bad = copy();
    bad.push(menuRow('Kopi', 'Es Teh', 'Manis', '32.5'));
    expect(errorOf(await x.importMenu(rina, rowsToCsv(bad), true))).toEqual([422, 'CSV_INVALID']);
    const ok = copy();
    const large = ok.find((r) => r[col('sku')] === 'AREN-L');
    if (large) large[col('base_price')] = '39000';
    ok.push(menuRow('Kopi', 'Es Kopi Susu', 'Regular', '25000'));
    const res = await x.importMenu(rina, rowsToCsv(ok), true);
    expect(res.statusCode).toBe(200);
    expect(summaryOf(res)).toEqual({
      applied: false,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });
    await untouched();
  });

  it('galat dibatasi 100 tetapi `total` memuat semuanya', async () => {
    const rows = [
      [...MENU_CSV_COLUMNS],
      ...Array.from({ length: 150 }, (_, i) => menuRow('Kopi', `P${String(i)}`, 'V', 'abc')),
    ];
    const res = await x.importMenu(rina, rowsToCsv(rows));
    const e = ApiErrorSchema.parse(res.json());
    expect(res.statusCode).toBe(422);
    expect(e.code === 'CSV_INVALID' && [e.details.errors.length, e.details.total]).toEqual([
      100, 150,
    ]);
    await untouched();
  });

  it('tanpa kolom sku, kolom tak dikenal, atau kolom ganda → 400 CSV_HEADER_INVALID; file kosong juga', async () => {
    const noSku = exported.map((r) => r.filter((_, i) => i !== col('sku')));
    expect(errorOf(await x.importMenu(rina, rowsToCsv(noSku)))).toEqual([
      400,
      'CSV_HEADER_INVALID',
    ]);
    const extra = exported.map((r, i) => [...r, i === 0 ? 'warna' : 'merah']);
    expect(errorOf(await x.importMenu(rina, rowsToCsv(extra)))).toEqual([
      400,
      'CSV_HEADER_INVALID',
    ]);
    const dup = exported.map((r) => [...r, r[0] ?? '']);
    expect(errorOf(await x.importMenu(rina, rowsToCsv(dup)))).toEqual([400, 'CSV_HEADER_INVALID']);
    expect(errorOf(await x.importMenu(rina, ''))).toEqual([400, 'CSV_HEADER_INVALID']);
    await untouched();
  });

  it('header tanpa beda huruf besar/kecil dan urutan bebas diterima', async () => {
    const shuffled = exported.map((r) => [...r].reverse());
    shuffled[0] = (shuffled[0] ?? []).map((h) => h.toUpperCase());
    const res = await x.importMenu(rina, rowsToCsv(shuffled));
    expect(summaryOf(res).summary).toEqual({ created: 0, updated: 0, archived: 0, unchanged: 2 });
  });

  it('2.001 baris data → 413 CSV_TOO_LARGE; 2.000 baris lolos ke validasi; > 1 MB → 413', async () => {
    const blank = Array<string>(MENU_CSV_COLUMNS.length).fill('x');
    const many = (n: number) =>
      rowsToCsv([[...MENU_CSV_COLUMNS], ...Array.from({ length: n }, () => blank)]);
    expect(errorOf(await x.importMenu(rina, many(CSV_IMPORT_MAX_ROWS + 1)))).toEqual([
      413,
      'CSV_TOO_LARGE',
    ]);
    expect(errorOf(await x.importMenu(rina, many(CSV_IMPORT_MAX_ROWS)))).toEqual([
      422,
      'CSV_INVALID',
    ]);
    const huge = `${rowsToCsv(exported)}${'#'.repeat(CSV_IMPORT_MAX_BYTES)}`;
    expect(errorOf(await x.importMenu(rina, huge))).toEqual([413, 'CSV_TOO_LARGE']);
    await untouched();
  });

  it('CSV rusak (kutip tak tertutup) → 422 CSV_MALFORMED dengan nomor baris', async () => {
    const res = await x.importMenu(rina, `${rowsToCsv(exported)}"tak tertutup,x\r\n`);
    const e = ApiErrorSchema.parse(res.json());
    expect(res.statusCode).toBe(422);
    expect(e.code === 'CSV_INVALID' && e.details.errors).toEqual([
      { row: 4, column: '', code: 'CSV_MALFORMED' },
    ]);
    await untouched();
  });
});
