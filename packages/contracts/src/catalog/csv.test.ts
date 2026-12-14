import { describe, expect, it } from 'vitest';

import { ApiErrorSchema, ERROR_STATUS } from '../common/http.js';
import {
  CsvExportQuerySchema,
  CsvImportQuerySchema,
  CsvImportResponseSchema,
  CsvSyntaxError,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  escapeFormulaCell,
  parseCsv,
  parseRupiahCell,
  toCsv,
  unescapeFormulaCell,
} from './csv.js';

describe('toCsv (CORE_CATALOG-002)', () => {
  it('BOM UTF-8, CRLF, RFC 4180 (kutip untuk pemisah, kutip, baris baru)', () => {
    const text = toCsv(
      [
        ['a', 'b;c', 'd'],
        ['say "hi"', 'x,y', 'l1\nl2'],
      ],
      ';',
    );
    expect(text).toBe('﻿a;"b;c";d\r\n"say ""hi""";x,y;"l1\nl2"\r\n');
  });

  it('escape injeksi formula OWASP: = + - @ tab CR diberi awalan apostrof', () => {
    for (const bad of ['=HYPERLINK("x")', '+1', '-1', '@SUM(A1)', '\tx', '\rx'])
      expect(escapeFormulaCell(bad)).toBe(`'${bad}`);
    expect(escapeFormulaCell('Kopi Susu')).toBe('Kopi Susu');
    expect(toCsv([['=1+1']], ',')).toBe("﻿'=1+1\r\n");
  });

  it('round-trip terhadap parseCsv, termasuk sel yang sudah berawalan apostrof + pemicu', () => {
    const cells = ['=HYPERLINK("x")', "'=sudah", "'Tis", '-5', 'a;b', 'c,d', 'e"f'];
    for (const delimiter of [',', ';'] as const) {
      const parsed = parseCsv(
        toCsv([['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7'], cells], delimiter),
      );
      expect(parsed.delimiter).toBe(delimiter);
      expect(parsed.rows[0]?.cells).toEqual(cells);
    }
    expect(unescapeFormulaCell("'=x")).toBe('=x');
    expect(unescapeFormulaCell("'Tis")).toBe("'Tis");
  });
});

describe('parseCsv (CORE_CATALOG-002)', () => {
  it('membuang BOM, mendeteksi `;` dari header, CRLF/LF/CR, melewati baris kosong, mencatat nomor baris', () => {
    const p = parseCsv('﻿SKU;Nama\r\nA1;Kopi\r\n\r\nB2;"Teh; hijau"\nC3;Susu\r');
    expect(p.delimiter).toBe(';');
    expect(p.header).toEqual(['SKU', 'Nama']);
    expect(p.rows).toEqual([
      { line: 2, cells: ['A1', 'Kopi'] },
      { line: 4, cells: ['B2', 'Teh; hijau'] },
      { line: 5, cells: ['C3', 'Susu'] },
    ]);
  });

  it('bawaan `,`; kutip ganda di dalam sel; sel kutip memuat baris baru', () => {
    const p = parseCsv('a,b\n"x ""y""","l1\nl2"\nz,w');
    expect(p.delimiter).toBe(',');
    expect(p.rows).toEqual([
      { line: 2, cells: ['x "y"', 'l1\nl2'] },
      { line: 4, cells: ['z', 'w'] },
    ]);
  });

  it('membuang awalan apostrof escape formula saat impor; apostrof biasa tetap', () => {
    const p = parseCsv('a,b\n"\'=HYPERLINK(""x"")",\'Tis\n');
    expect(p.rows[0]?.cells).toEqual(['=HYPERLINK("x")', "'Tis"]);
  });

  it('file kosong → header kosong; kutip tak tertutup / kutip di tengah sel → CsvSyntaxError', () => {
    expect(parseCsv('')).toEqual({ delimiter: ',', header: [], rows: [] });
    expect(() => parseCsv('a,b\n"x,y\n')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('a,b\nx"y,z\n')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('a,b\n"x"y,z\n')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('a,b\nok,ok\n"x,y\n')).toThrow(expect.objectContaining({ line: 3 }));
  });
});

describe('parseRupiahCell (CORE_CATALOG-002)', () => {
  it('menerima 32000, 32.000, 32,000, Rp 32.000 dan variannya', () => {
    for (const ok of [
      '32000',
      '32.000',
      '32,000',
      'Rp 32.000',
      'Rp32.000',
      'rp. 32.000',
      ' 0 ',
      '1.250.000',
      '032',
    ])
      expect({ ok, r: parseRupiahCell(ok).ok }).toEqual({ ok, r: true });
    expect(parseRupiahCell('Rp 32.000')).toEqual({ ok: true, value: 32_000n });
    expect(parseRupiahCell('1,250,000')).toEqual({ ok: true, value: 1_250_000n });
    expect(parseRupiahCell('0')).toEqual({ ok: true, value: 0n });
  });

  it('menolak desimal, campuran pemisah, minus, kosong, huruf, dan di atas RUPIAH_MAX → PRICE_INVALID', () => {
    for (const bad of [
      '32.5',
      '32,50',
      '32.50',
      '32.000,50',
      '1.2.3',
      '-1',
      '',
      'Rp',
      '12a',
      '1000000000000',
    ])
      expect({ bad, r: parseRupiahCell(bad) }).toEqual({
        bad,
        r: { ok: false, code: 'PRICE_INVALID' },
      });
    expect(parseRupiahCell('999999999999')).toEqual({ ok: true, value: 999_999_999_999n });
  });
});

describe('skema kontrak CSV', () => {
  it('kolom BR-02-13', () => {
    expect(MENU_CSV_COLUMNS).toHaveLength(11);
    expect(MODIFIER_CSV_COLUMNS).toHaveLength(12);
  });

  it('query ekspor/impor: bawaan, nilai sah, selain itu ditolak', () => {
    expect(CsvExportQuerySchema.parse({})).toEqual({ delimiter: 'comma' });
    expect(CsvExportQuerySchema.parse({ delimiter: 'semicolon' }).delimiter).toBe('semicolon');
    expect(CsvExportQuerySchema.safeParse({ delimiter: 'tab' }).success).toBe(false);
    expect(CsvImportQuerySchema.parse({})).toEqual({ dryRun: false });
    expect(CsvImportQuerySchema.parse({ dryRun: 'true' })).toEqual({ dryRun: true });
    expect(CsvImportQuerySchema.safeParse({ dryRun: 'yes' }).success).toBe(false);
  });

  it('respons ringkasan + galat 422 CSV_INVALID {errors,total} dan status HTTP kode CSV', () => {
    const summary = { created: 1, updated: 1, archived: 0, unchanged: 2 };
    expect(CsvImportResponseSchema.parse({ applied: true, summary })).toEqual({
      applied: true,
      summary,
    });
    expect(ERROR_STATUS).toMatchObject({
      CSV_HEADER_INVALID: 400,
      CSV_TOO_LARGE: 413,
      CSV_INVALID: 422,
    });
    const invalid = {
      code: 'CSV_INVALID',
      message: 'x',
      details: { errors: [{ row: 2, column: 'base_price', code: 'PRICE_INVALID' }], total: 1 },
    };
    expect(ApiErrorSchema.parse(invalid)).toEqual(invalid);
    const tooMany = {
      ...invalid,
      details: { errors: Array(101).fill({ row: 2, column: 'a', code: 'X' }), total: 101 },
    };
    expect(ApiErrorSchema.safeParse(tooMany).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ code: 'CSV_INVALID', message: 'x' }).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ code: 'CSV_TOO_LARGE', message: 'x' }).success).toBe(true);
  });
});
