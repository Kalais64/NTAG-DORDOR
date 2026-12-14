import { createHash, randomInt } from 'node:crypto';

import {
  CSV_MAX_BYTES,
  CSV_MAX_ERRORS,
  CSV_MAX_ROWS,
  CsvCodeSchema,
  parseCsv,
  parseCsvBoolean,
  parseCsvInt,
  parseCsvStatus,
  parseRupiahCell,
} from '@seduhin/contracts';
import type { CsvRowError, ParsedCsvRow } from '@seduhin/contracts';
import type { z } from 'zod';

import { ApiException } from '../../../platform/http/api-exception.js';

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Validasi byte ≤1 MB, UTF-8 sah, sintaks CSV, header tepat (urutan bebas), dan ≤2.000 baris data. */
export function parseCsvUpload<C extends string>(raw: Buffer, expected: readonly C[]) {
  if (raw.byteLength > CSV_MAX_BYTES)
    throw new ApiException('CSV_TOO_LARGE', `Berkas melebihi batas ${String(CSV_MAX_BYTES)} byte`);
  let text: string;
  try {
    text = UTF8_FATAL.decode(raw);
  } catch {
    throw new ApiException('CSV_HEADER_INVALID', 'Berkas CSV bukan UTF-8 yang sah');
  }
  const parsed = parseCsv(text);
  if (!parsed.ok) {
    if (parsed.reason === 'EMPTY' || parsed.row === 1)
      throw new ApiException('CSV_HEADER_INVALID', 'Header CSV kosong atau tidak sah');
    throw new ApiException('CSV_INVALID', 'Sintaks baris CSV tidak sah', {
      errors: [{ row: parsed.row, column: 'row', code: 'ROW_MALFORMED' }],
    });
  }
  const seen = new Set<string>();
  const allowed = new Set<string>(expected);
  for (const h of parsed.headers) {
    if (!allowed.has(h) || seen.has(h))
      throw new ApiException('CSV_HEADER_INVALID', `Kolom header CSV tidak sah atau ganda: ${h}`);
    seen.add(h);
  }
  if (seen.size !== expected.length)
    throw new ApiException('CSV_HEADER_INVALID', 'Kolom header CSV tidak lengkap');
  if (parsed.rows.length > CSV_MAX_ROWS)
    throw new ApiException('CSV_TOO_LARGE', `Jumlah baris melebihi batas ${String(CSV_MAX_ROWS)}`);
  return {
    sha256: createHash('sha256').update(raw).digest('hex'),
    index: Object.fromEntries(parsed.headers.map((h, i) => [h, i])) as Record<C, number>,
    rows: parsed.rows,
  };
}

/** Pembaca sel per baris: melapor galat ke `errors` dan mengembalikan `null` saat tidak sah. */
export function rowReader<C extends string>(
  r: ParsedCsvRow,
  index: Record<C, number>,
  errors: CsvRowError[],
) {
  const err = (column: C, code: CsvRowError['code']) => (
    errors.push({ row: r.rowNumber, column, code }),
    null
  );
  const raw = (c: C) => (r.cells[index[c]] ?? '').trim();
  const parse = <T>(c: C, fn: (s: string) => T | null, code: CsvRowError['code']) =>
    fn(raw(c)) ?? err(c, code);
  const zod = (c: C, s: z.ZodType<string>) => {
    const p = s.safeParse(raw(c));
    return p.success ? p.data : err(c, 'TEXT_INVALID');
  };
  return {
    raw,
    err,
    text: (c: C, s: z.ZodType<string>) => (raw(c) ? zod(c, s) : err(c, 'REQUIRED')),
    code: (c: C) => (raw(c) ? zod(c, CsvCodeSchema) : undefined),
    rupiah: (c: C) => (raw(c) ? parse(c, parseRupiahCell, 'PRICE_INVALID') : err(c, 'REQUIRED')),
    bool: (c: C, req: boolean) =>
      raw(c) ? parse(c, parseCsvBoolean, 'BOOLEAN_INVALID') : req ? err(c, 'REQUIRED') : false,
    reqInt: (c: C) => (raw(c) ? parse(c, parseCsvInt, 'INTEGER_INVALID') : err(c, 'REQUIRED')),
    optInt: (c: C) => (raw(c) ? parse(c, parseCsvInt, 'INTEGER_INVALID') : undefined),
    status: (c: C) => (raw(c) ? parse(c, parseCsvStatus, 'STATUS_INVALID') : ('active' as const)),
  };
}

export function groupBy<T>(items: readonly T[], keyOf: (x: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = keyOf(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

export function checkMismatch<T extends { row: number }>(
  base: T,
  rows: readonly T[],
  checks: readonly (readonly [string, (x: T) => unknown])[],
  code: 'PRODUCT_FIELDS_MISMATCH' | 'GROUP_FIELDS_MISMATCH',
  errors: CsvRowError[],
): void {
  for (const r of rows)
    for (const [column, get] of checks)
      if (get(r) !== get(base)) errors.push({ row: r.row, column, code });
}

export function throwIfCsvErrors(errors: readonly CsvRowError[]): void {
  if (!errors.length) return;
  const sorted = [...errors].sort((a, b) => a.row - b.row);
  throw new ApiException('CSV_INVALID', 'Validasi berkas CSV gagal', {
    errors: sorted.slice(0, CSV_MAX_ERRORS),
  });
}

/** `sku` buatan server (`V` + 6 karakter base32, BR-02-13) unik per tenant. */
export function serverSku(taken: Set<string>): string {
  let sku: string;
  do sku = 'V' + Array.from({ length: 6 }, () => BASE32.charAt(randomInt(32))).join('');
  while (taken.has(sku));
  taken.add(sku);
  return sku;
}
