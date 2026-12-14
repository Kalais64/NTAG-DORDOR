import { z } from 'zod';

import { RUPIAH_MAX } from '../common/rupiah.js';
import type { Rupiah } from '../common/rupiah.js';

// CORE_CATALOG-002 · katalog lewat CSV (BR-02-13): kolom, parser/formatter RFC 4180 dengan escape injeksi formula
// (OWASP), sel Rupiah, dan skema respons/galat impor. Dipakai API (ekspor/impor) dan frontend (pratinjau galat).

/** Kolom `menu.csv` (satu baris per varian), BR-02-13. Urutan = urutan ekspor; impor bebas urutan & huruf. */
export const MENU_CSV_COLUMNS = [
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
] as const;

/** Kolom `modifier.csv` (satu baris per opsi), BR-02-13. */
export const MODIFIER_CSV_COLUMNS = [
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
] as const;

/** Batas satu file impor (ERD §6): ≤1 MB, ≤2.000 baris data; galat yang dikirim ≤100. */
export const CSV_IMPORT_MAX_BYTES = 1_048_576;
export const CSV_IMPORT_MAX_ROWS = 2000;
export const CSV_IMPORT_MAX_ERRORS = 100;

export type CsvDelimiter = ',' | ';';
const BOM = '﻿';

/** Awal sel yang dibaca spreadsheet sebagai formula (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** Sel yang sudah berawalan `'` lalu pemicu formula: diberi `'` lagi agar impor (buang satu `'`) tidak mengubah isinya. */
const ESCAPED_FORMULA = /^'+[=+\-@\t\r]/;

/** Sel ekspor → teks aman: awalan `'` bila akan dibaca sebagai formula. */
export function escapeFormulaCell(value: string): string {
  return FORMULA_START.test(value) || ESCAPED_FORMULA.test(value) ? `'${value}` : value;
}

/** Kebalikan `escapeFormulaCell` pada impor: buang satu `'` awal bila sesudahnya (`'` berulang) pemicu formula. */
export function unescapeFormulaCell(value: string): string {
  return ESCAPED_FORMULA.test(value) ? value.slice(1) : value;
}

function quoteCell(cell: string, delimiter: CsvDelimiter): string {
  return cell.includes(delimiter) || /["\r\n]/.test(cell)
    ? `"${cell.replaceAll('"', '""')}"`
    : cell;
}

/** Baris → CSV UTF-8 (BOM), CRLF, RFC 4180; setiap sel di-escape terhadap injeksi formula. Baris pertama = header. */
export function toCsv(rows: readonly (readonly string[])[], delimiter: CsvDelimiter): string {
  const body = rows
    .map((r) => r.map((c) => quoteCell(escapeFormulaCell(c), delimiter)).join(delimiter))
    .join('\r\n');
  return `${BOM}${body}${rows.length > 0 ? '\r\n' : ''}`;
}

/** Satu rekaman: `line` = nomor baris file tempat rekaman mulai (header = 1), `cells` sudah tanpa awalan escape formula. */
export interface CsvRecord {
  line: number;
  cells: string[];
}
export interface ParsedCsv {
  delimiter: CsvDelimiter;
  /** Sel header apa adanya (di-trim), `[]` bila file kosong. */
  header: string[];
  /** Rekaman data; baris kosong dilewati. */
  rows: CsvRecord[];
}

/** Kutip tidak tertutup / karakter setelah kutip penutup. `line` = baris tempat sel bermasalah mulai. */
export class CsvSyntaxError extends Error {
  override readonly name = 'CsvSyntaxError';
  constructor(readonly line: number) {
    super(`CSV rusak di baris ${String(line)}`);
  }
}

/** Pemisah dari baris header: `;` bila lebih banyak dari `,` di luar kutip, selain itu `,`. */
function detectDelimiter(text: string): CsvDelimiter {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === '\n' || ch === '\r') break;
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }
  return semicolons > commas ? ';' : ',';
}

/**
 * RFC 4180: kutip ganda, `""` = kutip, CR/LF/CRLF sebagai akhir baris, baris kosong dilewati. Membuang BOM UTF-8,
 * mendeteksi `,`/`;` dari header, dan membuang awalan `'` escape formula dari setiap sel data. Melempar `CsvSyntaxError`.
 */
export function parseCsv(input: string): ParsedCsv {
  const text = input.startsWith(BOM) ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  const endCell = () => {
    cells.push(cell);
    cell = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endCell();
    if (cells.length > 1 || cells[0] !== '') records.push({ line: start, cells });
    cells = [];
    start = line;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"' && text.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === delimiter) endCell();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text.charAt(i + 1) === '\n') i++;
      line++;
      endRecord();
    } else if (ch === '"' && cell === '' && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (ch === '"' || wasQuoted) {
      // kutip di tengah sel atau karakter setelah kutip penutup.
      throw new CsvSyntaxError(line);
    } else cell += ch;
  }
  if (quoted) throw new CsvSyntaxError(start);
  if (cell !== '' || cells.length > 0 || wasQuoted) endRecord();
  const [head, ...rest] = records;
  return {
    delimiter,
    header: head ? head.cells.map((c) => c.trim()) : [],
    rows: rest.map((r) => ({ line: r.line, cells: r.cells.map(unescapeFormulaCell) })),
  };
}

export type RupiahCell = { ok: true; value: Rupiah } | { ok: false; code: 'PRICE_INVALID' };

const PLAIN_DIGITS = /^\d+$/;
/** Pemisah ribuan kelompok 3 digit, satu jenis pemisah (`.` atau `,`) saja. */
const GROUPED_DIGITS = /^\d{1,3}(?:\.\d{3})+$|^\d{1,3}(?:,\d{3})+$/;

/**
 * Sel harga → Rupiah utuh ≥0: `32000`, `32.000`, `32,000`, `Rp 32.000`. Desimal (`32.5`, `32,50`), campuran pemisah,
 * minus, kosong, atau > `RUPIAH_MAX` → `PRICE_INVALID`.
 */
export function parseRupiahCell(raw: string): RupiahCell {
  const text = raw.trim().replace(/^rp\.?\s*/i, '');
  if (!PLAIN_DIGITS.test(text) && !GROUPED_DIGITS.test(text))
    return { ok: false, code: 'PRICE_INVALID' };
  const value = BigInt(text.replaceAll(/[.,]/g, ''));
  return value > RUPIAH_MAX ? { ok: false, code: 'PRICE_INVALID' } : { ok: true, value };
}

/** `?delimiter=` ekspor; bawaan `comma`. */
export const CsvExportQuerySchema = z.strictObject({
  delimiter: z.enum(['comma', 'semicolon']).default('comma'),
});
export const CSV_DELIMITER_CHAR: Record<'comma' | 'semicolon', CsvDelimiter> = {
  comma: ',',
  semicolon: ';',
};

/** `?dryRun=` impor: hanya `true`/`false`, bawaan `false`. */
export const CsvImportQuerySchema = z.strictObject({
  dryRun: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/**
 * Body `POST /catalog/import/{menu|modifier}`: isi file `text/csv` sebagai teks UTF-8 (BOM boleh). Batas ukuran/baris
 * diperiksa use case (413 `CSV_TOO_LARGE`), bukan skema, agar galatnya tetap bernama.
 */
export const CsvImportTextSchema = z.string();

/** Ringkasan impor (varian untuk `menu.csv`, opsi untuk `modifier.csv`). */
export const CsvImportSummarySchema = z.object({
  created: z.int().min(0),
  updated: z.int().min(0),
  archived: z.int().min(0),
  unchanged: z.int().min(0),
});
/** `applied=false` = `dryRun`: ringkasan tanpa tulisan. Tanpa perubahan → `applied=true`, semua `unchanged`. */
export const CsvImportResponseSchema = z.object({
  applied: z.boolean(),
  summary: CsvImportSummarySchema,
});

/** Galat satu sel: `row` = nomor baris file (header = 1), `column` = nama kolom ('' bila seluruh baris/file). */
export const CsvRowErrorSchema = z.object({
  row: z.int().min(1),
  column: z.string(),
  code: z.string().min(1),
});
/** `details` galat 422 `CSV_INVALID`: ≤`CSV_IMPORT_MAX_ERRORS` galat pertama (urut baris) + jumlah seluruhnya. */
export const CsvInvalidDetailsSchema = z.object({
  errors: z.array(CsvRowErrorSchema).max(CSV_IMPORT_MAX_ERRORS),
  total: z.int().min(0),
});

/** Kode galat baris `menu.csv`; `code` di skema tetap `string` agar kode `checkGroupRules` (modifier) ikut lolos. */
export const MENU_CSV_ERROR_CODES = [
  'CSV_MALFORMED',
  'ROW_COLUMNS_MISMATCH',
  'FIELD_INVALID',
  'PRICE_INVALID',
  'SKU_NOT_FOUND',
  'SKU_DUPLICATE',
  'VARIANT_DUPLICATE',
  'PRODUCT_FIELDS_MISMATCH',
  'DEFAULT_VARIANT_MULTIPLE',
  'GROUP_CODE_UNKNOWN',
] as const;

export type CsvImportText = z.output<typeof CsvImportTextSchema>;
export type CsvImportSummary = z.output<typeof CsvImportSummarySchema>;
export type CsvImportResponse = z.output<typeof CsvImportResponseSchema>;
export type CsvRowError = z.output<typeof CsvRowErrorSchema>;
export type CsvInvalidDetails = z.output<typeof CsvInvalidDetailsSchema>;
