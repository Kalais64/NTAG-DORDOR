import { parseRupiahCell } from '@seduhin/contracts';
import type { CsvRecord, Rupiah } from '@seduhin/contracts';

// CORE_CATALOG-002 · nilai sel CSV (aturan sistem): teks di-trim, boolean, status, bilangan bulat. Dipakai `menu.csv`
// dan `modifier.csv`; pelanggaran dipetakan ke galat `{row, column, code}` oleh pemanggil.

const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const TRUE = new Set(['ya', 'yes', 'true', '1']);
const FALSE = new Set(['tidak', 'no', 'false', '0']);
const ACTIVE = new Set(['active', 'aktif']);
const ARCHIVED = new Set(['archived', 'arsip']);

/** Header sah: persis kolom yang diminta (tanpa beda huruf besar/kecil, urutan bebas, tanpa ganda). Hasil: kolom → indeks. */
export function mapHeader(
  header: readonly string[],
  columns: readonly string[],
): Map<string, number> | null {
  const index = new Map<string, number>();
  for (const [i, h] of header.entries()) {
    const name = h.toLowerCase();
    if (!columns.includes(name) || index.has(name)) return null;
    index.set(name, i);
  }
  return columns.every((c) => index.has(c)) ? index : null;
}

/** Teks satu baris di-trim, `min`–`max` karakter tanpa karakter kontrol; selain itu `null`. */
export function textCell(raw: string, max: number, min = 1): string | null {
  const v = raw.trim();
  return v.length >= min && v.length <= max && !CONTROL.test(v) ? v : null;
}

/** `ya/tidak/yes/no/true/false/1/0`; kosong = `fallback`; lainnya `null`. */
export function boolCell(raw: string, fallback?: boolean): boolean | null | undefined {
  const v = raw.trim().toLowerCase();
  if (v === '') return fallback;
  if (TRUE.has(v)) return true;
  return FALSE.has(v) ? false : null;
}

/** `active/aktif/archived/arsip`; kosong = `active`; lainnya `null`. */
export function statusCell(raw: string): 'active' | 'archived' | null {
  const v = raw.trim().toLowerCase();
  if (v === '' || ACTIVE.has(v)) return 'active';
  return ARCHIVED.has(v) ? 'archived' : null;
}

/** Bilangan bulat tak bertanda (`0`, `12`); kosong → `undefined`; lainnya `null`. */
export function intCell(raw: string): number | null | undefined {
  const v = raw.trim();
  if (v === '') return undefined;
  return /^\d{1,9}$/.test(v) ? Number(v) : null;
}

export interface RowIssue {
  row: number;
  column: string;
  code: string;
}

/** Pembaca satu baris: mengumpulkan galat `{row, column, code}` per kolom; nilai tak sah → `undefined`. */
export class RowReader {
  constructor(
    private readonly record: CsvRecord,
    private readonly index: ReadonlyMap<string, number>,
    private readonly issues: RowIssue[],
  ) {}

  get row(): number {
    return this.record.line;
  }

  raw(column: string): string {
    return this.record.cells[this.index.get(column) ?? -1] ?? '';
  }

  /** Catat galat kolom; selalu `undefined` agar pemanggil bisa `return this.fail(...)`. */
  fail(column: string, code: string): undefined {
    this.issues.push({ row: this.record.line, column, code });
    return undefined;
  }

  text(column: string, max: number): string | undefined {
    const v = textCell(this.raw(column), max);
    if (v === null) this.fail(column, 'FIELD_INVALID');
    return v ?? undefined;
  }

  optionalText(column: string, max: number): string | undefined {
    return this.raw(column).trim() === '' ? undefined : this.text(column, max);
  }

  bool(column: string, fallback: boolean): boolean | undefined {
    const v = boolCell(this.raw(column), fallback);
    if (v === null) this.fail(column, 'FIELD_INVALID');
    return v ?? undefined;
  }

  /** Boolean opsional: kosong → `undefined` tanpa galat. */
  optionalBool(column: string): boolean | undefined {
    const v = boolCell(this.raw(column));
    if (v === null) this.fail(column, 'FIELD_INVALID');
    return v ?? undefined;
  }

  status(column: string): 'active' | 'archived' | undefined {
    const v = statusCell(this.raw(column));
    if (v === null) this.fail(column, 'FIELD_INVALID');
    return v ?? undefined;
  }

  int(column: string): number | undefined {
    const v = intCell(this.raw(column));
    if (v === null) this.fail(column, 'FIELD_INVALID');
    return v ?? undefined;
  }

  price(column: string): Rupiah | undefined {
    const r = parseRupiahCell(this.raw(column));
    if (!r.ok) this.fail(column, r.code);
    return r.ok ? r.value : undefined;
  }
}
