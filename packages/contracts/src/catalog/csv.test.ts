import { describe, expect, it } from 'vitest';

import {
  CSV_MAX_BYTES,
  CSV_MAX_ERRORS,
  CSV_MAX_ROWS,
  CatalogExportQuerySchema,
  CatalogImportQuerySchema,
  CatalogImportResponseSchema,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  escapeCsvFormula,
  parseCsv,
  parseCsvBoolean,
  parseCsvInt,
  parseCsvStatus,
  parseRupiahCell,
  toCsv,
  unescapeCsvFormula,
} from './csv.js';

describe('catalog/csv (CORE_CATALOG-002)', () => {
  it('konstanta kolom BR-02-13 & batas sistem', () => {
    expect(MENU_CSV_COLUMNS).toEqual([
      'sku',
      'category',
      'product',
      'variant',
      'base_price',
      'is_default_variant',
      'taxable',
      'requires_preparation',
      'modifier_groups',
      'sort_order',
      'status',
    ]);
    expect(MODIFIER_CSV_COLUMNS).toEqual([
      'group_code',
      'group_name',
      'min_select',
      'max_select',
      'max_qty_per_option',
      'group_sort',
      'option_code',
      'option_name',
      'price_delta',
      'is_default',
      'option_sort',
      'status',
    ]);
    expect(CSV_MAX_BYTES).toBe(1_048_576);
    expect(CSV_MAX_ROWS).toBe(2_000);
    expect(CSV_MAX_ERRORS).toBe(100);
  });

  it('toCsv + parseCsv round-trip koma & titik koma, BOM, CRLF, kutip RFC 4180', () => {
    const rows = [
      ['sku', 'product', 'variant'],
      ['AREN-M', 'Aren "Palm", Latte', 'Medium; Ice'],
    ];
    for (const delimiter of ['comma', 'semicolon'] as const) {
      const csv = toCsv(rows, delimiter);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv.endsWith('\r\n')).toBe(true);
      const parsed = parseCsv(csv);
      expect(parsed).toEqual({
        ok: true,
        delimiter,
        headers: ['sku', 'product', 'variant'],
        rows: [{ rowNumber: 2, cells: ['AREN-M', 'Aren "Palm", Latte', 'Medium; Ice'] }],
      });
    }
  });

  it('injeksi formula OWASP: =, +, -, @, tab, CR diawali petik tunggal saat ekspor dan dibuang saat impor', () => {
    for (const bad of ['=HYPERLINK("x")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd']) {
      const escaped = escapeCsvFormula(bad);
      expect(escaped).toBe(`'${bad}`);
      expect(unescapeCsvFormula(escaped)).toBe(bad);
    }
    expect(escapeCsvFormula('Aren Palm Latte')).toBe('Aren Palm Latte');
    expect(unescapeCsvFormula("'O'Brien")).toBe("'O'Brien");

    const csv = toCsv([
      ['sku', 'product'],
      ['V1', '=HYPERLINK("x")'],
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"` /* quoted because of " */);
    const parsed = parseCsv(csv);
    expect(parsed.ok && parsed.rows[0]?.cells).toEqual(['V1', '=HYPERLINK("x")']);
  });

  it('parseCsv menolak kosong, kutip tak tertutup, dan kutip liar dengan nomor baris', () => {
    expect(parseCsv('')).toEqual({ ok: false, reason: 'EMPTY', row: 1 });
    expect(parseCsv('a,b\n1,"unclosed')).toEqual({ ok: false, reason: 'UNCLOSED_QUOTE', row: 2 });
    expect(parseCsv('a,b\n1,bad"quote')).toEqual({ ok: false, reason: 'STRAY_QUOTE', row: 2 });
    expect(parseCsv('a,b\n1,"bad"x')).toEqual({ ok: false, reason: 'STRAY_QUOTE', row: 2 });
  });

  it('parseRupiahCell: terima angka/pemisah ribuan 3 digit/Rp; tolak desimal/negatif/kontrol/melebihi maks', () => {
    expect(parseRupiahCell('0')).toBe(0n);
    expect(parseRupiahCell('32000')).toBe(32_000n);
    expect(parseRupiahCell('32.000')).toBe(32_000n);
    expect(parseRupiahCell('32,000')).toBe(32_000n);
    expect(parseRupiahCell('Rp 32.000')).toBe(32_000n);
    expect(parseRupiahCell('Rp. 1.250.000')).toBe(1_250_000n);
    expect(parseRupiahCell('rp 1,250,000')).toBe(1_250_000n);
    expect(parseRupiahCell('999999999999')).toBe(999_999_999_999n);
    for (const bad of [
      '',
      'Rp',
      '32.5',
      '32,50',
      '0.500',
      '0,500',
      '32.000,00',
      '32,000.00',
      '-5000',
      '1000000000000',
      'abc',
      '32000\n',
    ])
      expect(parseRupiahCell(bad)).toBeNull();
  });

  it('parseCsvBoolean, parseCsvStatus, parseCsvInt', () => {
    for (const t of ['ya', 'YA', 'yes', 'true', '1']) expect(parseCsvBoolean(t)).toBe(true);
    for (const f of ['tidak', 'no', 'FALSE', '0']) expect(parseCsvBoolean(f)).toBe(false);
    for (const b of ['', 'maybe', '2', 'ya\n']) expect(parseCsvBoolean(b)).toBeNull();

    for (const a of ['active', 'AKTIF']) expect(parseCsvStatus(a)).toBe('active');
    for (const r of ['archived', 'Arsip']) expect(parseCsvStatus(r)).toBe('archived');
    for (const b of ['', 'deleted', 'active\t']) expect(parseCsvStatus(b)).toBeNull();

    expect(parseCsvInt('0')).toBe(0);
    expect(parseCsvInt('-5')).toBe(-5);
    expect(parseCsvInt('12')).toBe(12);
    for (const b of ['', '1.5', 'abc', '99999999999']) expect(parseCsvInt(b)).toBeNull();
  });

  it('skema query & respons CSV ketat', () => {
    expect(CatalogExportQuerySchema.parse({})).toEqual({ delimiter: 'comma' });
    expect(CatalogExportQuerySchema.parse({ delimiter: 'semicolon' })).toEqual({
      delimiter: 'semicolon',
    });
    expect(CatalogImportQuerySchema.parse({})).toEqual({ dryRun: false });
    expect(CatalogImportQuerySchema.parse({ dryRun: 'true' })).toEqual({ dryRun: true });
    expect(CatalogImportQuerySchema.safeParse({ dryRun: '1' }).success).toBe(false);
    expect(
      CatalogImportResponseSchema.parse({
        applied: true,
        summary: { created: 1, updated: 2, archived: 0, unchanged: 3 },
      }),
    ).toEqual({ applied: true, summary: { created: 1, updated: 2, archived: 0, unchanged: 3 } });
  });
});
