import { z } from 'zod';

import { RUPIAH_MAX } from '../common/rupiah.js';
import { singleLineText } from '../common/text.js';
import { MODIFIER_RULE_CODES } from './modifier.js';

// CORE_CATALOG-002 · kontrak CSV katalog (`menu.csv` & `modifier.csv`, BR-02-13). Murni (tanpa Node builtins).
export const CSV_MAX_BYTES = 1_048_576; // 1 MiB
export const CSV_MAX_ROWS = 2_000;
export const CSV_MAX_ERRORS = 100;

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
export type MenuCsvColumn = (typeof MENU_CSV_COLUMNS)[number];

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
export type ModifierCsvColumn = (typeof MODIFIER_CSV_COLUMNS)[number];

export const CsvDelimiterSchema = z.enum(['comma', 'semicolon']);
export type CsvDelimiter = z.output<typeof CsvDelimiterSchema>;

export const CatalogExportQuerySchema = z.strictObject({
  delimiter: CsvDelimiterSchema.default('comma'),
});
export const CatalogImportQuerySchema = z.strictObject({
  dryRun: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/** Kode galat per baris impor CSV (422 `CSV_INVALID`); aturan BR-02-3 memakai `MODIFIER_RULE_CODES` apa adanya. */
export const CSV_ROW_ERROR_CODES = [
  ...MODIFIER_RULE_CODES,
  'REQUIRED',
  'TEXT_INVALID',
  'PRICE_INVALID',
  'BOOLEAN_INVALID',
  'INTEGER_INVALID',
  'STATUS_INVALID',
  'SKU_NOT_FOUND',
  'DUPLICATE_SKU',
  'PRODUCT_FIELDS_MISMATCH',
  'DEFAULT_VARIANT_MULTIPLE',
  'GROUP_CODE_UNKNOWN',
  'CODE_NOT_FOUND',
  'DUPLICATE_CODE',
  'GROUP_FIELDS_MISMATCH',
  'ROW_MALFORMED',
] as const;
export type CsvRowErrorCode = (typeof CSV_ROW_ERROR_CODES)[number];

export const CsvRowErrorSchema = z.object({
  row: z.int().min(1),
  column: z.string().min(1),
  code: z.enum(CSV_ROW_ERROR_CODES),
});
export type CsvRowError = z.output<typeof CsvRowErrorSchema>;

export const CatalogImportSummarySchema = z.object({
  created: z.int().min(0),
  updated: z.int().min(0),
  archived: z.int().min(0),
  unchanged: z.int().min(0),
});
export const CatalogImportResponseSchema = z.object({
  applied: z.boolean(),
  summary: CatalogImportSummarySchema,
});
export type CatalogImportSummary = z.output<typeof CatalogImportSummarySchema>;
export type CatalogImportResponse = z.output<typeof CatalogImportResponseSchema>;

export const CsvCategoryNameSchema = singleLineText(40);
export const CsvItemNameSchema = singleLineText(80);
export const CsvCodeSchema = singleLineText(40);

const FORMULA = /^[=+\-@\t\r]/;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const TRUE_VALS = new Set(['ya', 'yes', 'true', '1']);
const FALSE_VALS = new Set(['tidak', 'no', 'false', '0']);

/** OWASP formula injection: awalan `'` pada sel diawali `=`, `+`, `-`, `@`, tab, atau CR. */
export const escapeCsvFormula = (v: string): string => (FORMULA.test(v) ? `'${v}` : v);
export const unescapeCsvFormula = (v: string): string =>
  v.length >= 2 && v.startsWith("'") && FORMULA.test(v.slice(1)) ? v.slice(1) : v;

/** Format matriks sel (baris 0 = header) ke CSV UTF-8 + BOM, CRLF, RFC 4180 + escape formula. */
export function toCsv(
  rows: readonly (readonly string[])[],
  delimiter: CsvDelimiter = 'comma',
): string {
  const sep = delimiter === 'semicolon' ? ';' : ',';
  const q = (c: string) => {
    const s = escapeCsvFormula(c);
    return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\uFEFF${rows.map((r) => r.map(q).join(sep)).join('\r\n')}\r\n`;
}

export interface ParsedCsvRow {
  rowNumber: number;
  cells: string[];
}
export type ParseCsvResult =
  | { ok: true; delimiter: CsvDelimiter; headers: string[]; rows: ParsedCsvRow[] }
  | { ok: false; reason: 'EMPTY' | 'UNCLOSED_QUOTE' | 'STRAY_QUOTE'; row: number };

/** Parser CSV RFC 4180: buang BOM, deteksi `,`/`;` dari header, CRLF/LF, buang `'` formula, nomor baris fisik. */
export function parseCsv(rawText: string): ParseCsvResult {
  const text = rawText.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  if (!text) return { ok: false, reason: 'EMPTY', row: 1 };
  const headerLine = text.split('\n', 1)[0] ?? '';
  const count = (ch: string) => headerLine.split(ch).length - 1;
  const delimiter: CsvDelimiter = count(';') > count(',') ? 'semicolon' : 'comma';
  const sep = delimiter === 'semicolon' ? ';' : ',';
  const records: ParsedCsvRow[] = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const startLine = line;
    const cells: string[] = [];
    for (;;) {
      let cell = '';
      if (text.charAt(i) === '"') {
        i++;
        let closed = false;
        while (i < text.length) {
          const ch = text.charAt(i++);
          if (ch === '"' && text.charAt(i) === '"') {
            cell += '"';
            i++;
          } else if (ch === '"') {
            closed = true;
            break;
          } else {
            if (ch === '\n') line++;
            cell += ch;
          }
        }
        if (!closed) return { ok: false, reason: 'UNCLOSED_QUOTE', row: startLine };
        const nx = text.charAt(i);
        if (nx !== sep && nx !== '\n' && i < text.length)
          return { ok: false, reason: 'STRAY_QUOTE', row: startLine };
      } else {
        const start = i;
        while (i < text.length && text.charAt(i) !== sep && text.charAt(i) !== '\n') {
          if (text.charAt(i) === '"') return { ok: false, reason: 'STRAY_QUOTE', row: startLine };
          i++;
        }
        cell = text.slice(start, i);
      }
      cells.push(cell);
      if (text.charAt(i) === sep) {
        i++;
        continue;
      }
      if (text.charAt(i) === '\n') i++;
      line++;
      break;
    }
    if (cells.length === 1 && cells[0] === '' && i >= text.length) break;
    records.push({ rowNumber: startLine, cells });
  }
  const [header, ...data] = records;
  if (!header) return { ok: false, reason: 'EMPTY', row: 1 };
  return {
    ok: true,
    delimiter,
    headers: header.cells.map((h) => h.trim().toLowerCase()),
    rows: data.map((r) => ({ rowNumber: r.rowNumber, cells: r.cells.map(unescapeCsvFormula) })),
  };
}

/** Harga Rupiah utuh ≥0 (`32000`, `32.000`, `32,000`, `Rp 32.000`); desimal/negatif/`>RUPIAH_MAX` → `null`. */
export function parseRupiahCell(raw: string): bigint | null {
  if (CONTROL.test(raw)) return null;
  const t = raw.trim().replace(/^rp\.?\s*/i, '');
  const d = /^(?:0|[1-9]\d*)$/.test(t)
    ? t
    : /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(t)
      ? t.replaceAll('.', '')
      : /^[1-9]\d{0,2}(?:,\d{3})+$/.test(t)
        ? t.replaceAll(',', '')
        : null;
  if (d === null) return null;
  const val = BigInt(d);
  return val <= RUPIAH_MAX ? val : null;
}

export const parseCsvBoolean = (raw: string): boolean | null => {
  if (CONTROL.test(raw)) return null;
  const v = raw.trim().toLowerCase();
  return TRUE_VALS.has(v) ? true : FALSE_VALS.has(v) ? false : null;
};

export const parseCsvStatus = (raw: string): 'active' | 'archived' | null => {
  if (CONTROL.test(raw)) return null;
  const v = raw.trim().toLowerCase();
  return v === 'active' || v === 'aktif'
    ? 'active'
    : v === 'archived' || v === 'arsip'
      ? 'archived'
      : null;
};

export const parseCsvInt = (raw: string): number | null => {
  if (CONTROL.test(raw)) return null;
  const v = raw.trim();
  if (!/^-?\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= -2_147_483_648 && n <= 2_147_483_647 ? n : null;
};
