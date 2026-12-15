import {
  API_PREFIX,
  ApiErrorSchema,
  AUTH_SCHEME,
  CatalogImportResponseSchema,
  CsvDelimiterSchema,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  type CatalogImportResponse,
  type CsvDelimiter,
  type CsvRowError,
  type CsvRowErrorCode,
} from '@seduhin/contracts';

import { apiBaseUrl, ApiFailure, NetworkFailure, ResponseMismatch } from '../../lib/api';
import { commonErrorText } from '../../lib/error-text';
import { withBoToken } from '../backoffice-auth/bo-session';

export type CatalogCsvKind = 'modifier' | 'menu';
export const CSV_DELIMITER_KEY = 'seduhin.catalog.csvDelimiter';

export function readSavedDelimiter(): CsvDelimiter {
  try {
    const p = CsvDelimiterSchema.safeParse(localStorage.getItem(CSV_DELIMITER_KEY));
    return p.success ? p.data : 'semicolon';
  } catch {
    return 'semicolon';
  }
}
export function saveDelimiter(d: CsvDelimiter): void {
  try {
    localStorage.setItem(CSV_DELIMITER_KEY, d);
  } catch {
    // Mode privat / kuota penuh: tetap jalan di memori.
  }
}

/** Pemetaan lengkap kode galat baris CSV dari kontrak (`CSV_ROW_ERROR_CODES`). */
export const ROW_ERROR_TEXT: Record<CsvRowErrorCode, string> = {
  MIN_SELECT_INVALID: 'Pilihan minimal harus bilangan bulat ≥ 0.',
  MAX_SELECT_INVALID: 'Pilihan maksimal harus bilangan bulat ≥ 1.',
  MIN_GT_MAX: 'Pilihan minimal melebihi pilihan maksimal.',
  MAX_QTY_INVALID: 'Maks per opsi harus 1–10 dan ≤ pilihan maksimal.',
  DEFAULT_EXCEEDS_MAX: 'Opsi bawaan aktif melebihi pilihan maksimal.',
  MIN_SELECT_UNSATISFIABLE: 'Pilihan minimal tidak dapat dipenuhi opsi aktif.',
  ARCHIVED_DEFAULT: 'Opsi arsip tidak boleh menjadi bawaan.',
  REQUIRED: 'Kolom wajib diisi.',
  TEXT_INVALID: 'Teks terlalu panjang atau berisi karakter tidak sah.',
  PRICE_INVALID: 'Harga harus Rupiah utuh ≥ 0 (tanpa desimal).',
  BOOLEAN_INVALID: 'Nilai harus ya/tidak (atau true/false/1/0).',
  INTEGER_INVALID: 'Nilai harus bilangan bulat.',
  STATUS_INVALID: 'Status harus active/aktif atau archived/arsip.',
  SKU_NOT_FOUND: 'SKU tidak ditemukan di brand ini.',
  DUPLICATE_SKU: 'SKU ganda dalam berkas.',
  PRODUCT_FIELDS_MISMATCH: 'Kolom produk tidak sama di semua baris produk ini.',
  DEFAULT_VARIANT_MULTIPLE: 'Lebih dari satu varian aktif ditandai bawaan.',
  GROUP_CODE_UNKNOWN: 'Kode grup modifier tidak ditemukan atau nonaktif.',
  CODE_NOT_FOUND: 'Kode grup/opsi tidak ditemukan di brand ini.',
  DUPLICATE_CODE: 'Kode ganda dalam berkas.',
  GROUP_FIELDS_MISMATCH: 'Kolom grup tidak sama di semua baris grup ini.',
  ROW_MALFORMED: 'Format baris CSV rusak (kutip atau jumlah kolom salah).',
};

export const extractRowErrors = (e: unknown): CsvRowError[] | null =>
  e instanceof ApiFailure && e.error?.code === 'CSV_INVALID' ? e.error.details.errors : null;

export function csvErrorText(e: unknown, kind: CatalogCsvKind): string {
  if (e instanceof ApiFailure) {
    if (e.code === 'CSV_HEADER_INVALID')
      return `Header CSV tidak sesuai. Kolom wajib: ${(kind === 'menu' ? MENU_CSV_COLUMNS : MODIFIER_CSV_COLUMNS).join(', ')}.`;
    if (e.code === 'CSV_TOO_LARGE') return 'Berkas terlalu besar (maks 1 MB dan 2.000 baris data).';
    if (e.code === 'FORBIDDEN')
      return 'Akun ini tidak punya izin mengelola katalog seluruh brand. Hubungi Owner.';
    if (e.code === 'CSV_INVALID')
      return 'Berkas berisi galat. Perbaiki baris di bawah lalu unggah ulang.';
  }
  return commonErrorText(e);
}

async function boRawFetch(path: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  return withBoToken(async (token) => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
    }, timeoutMs);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `${AUTH_SCHEME.bearer} ${token}`);
    let res: Response;
    try {
      res = await fetch(`${apiBaseUrl()}${API_PREFIX}${path}`, {
        ...init,
        headers,
        signal: abort.signal,
      });
    } catch (e) {
      throw new NetworkFailure(e instanceof Error ? e.message : 'network');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const json: unknown = await res.json().catch(() => null);
      const parsed = ApiErrorSchema.safeParse(json);
      const raw =
        typeof json === 'object' && json !== null && 'code' in json && typeof json.code === 'string'
          ? json.code
          : null;
      throw new ApiFailure(res.status, parsed.success ? parsed.data : null, raw);
    }
    return res;
  });
}

export async function exportCatalogCsv(kind: CatalogCsvKind, delimiter: CsvDelimiter) {
  const res = await boRawFetch(`/catalog/export/${kind}.csv?delimiter=${delimiter}`, {
    method: 'GET',
  });
  const filename =
    /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `${kind}.csv`;
  // `arrayBuffer` menjaga byte UTF-8 BOM (EF BB BF) untuk Excel; `res.text()` membuang BOM sesuai spec Fetch.
  return { filename, bytes: new Uint8Array(await res.arrayBuffer()) };
}

export async function importCatalogCsv(
  kind: CatalogCsvKind,
  csvText: string,
  dryRun: boolean,
): Promise<CatalogImportResponse> {
  const path = `/catalog/import/${kind}?dryRun=${dryRun ? 'true' : 'false'}`;
  const res = await boRawFetch(
    path,
    { method: 'POST', headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: csvText },
    30_000,
  );
  const parsed = CatalogImportResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new ResponseMismatch(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** Picu unduhan CSV; tempel `<a>` ke DOM & tunda `revokeObjectURL` agar aman di Safari iPad. */
export function triggerCsvDownload(filename: string, bytes: BlobPart): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: filename,
    rel: 'noopener',
  });
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

/** Baca teks UTF-8 dari berkas (fallback `FileReader` untuk jsdom/browser lama). */
export const readFileText = (file: File): Promise<string> =>
  typeof file.text === 'function'
    ? file.text()
    : new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => {
          resolve(typeof r.result === 'string' ? r.result : '');
        };
        r.onerror = () => {
          reject(new Error('Gagal membaca berkas'));
        };
        r.readAsText(file, 'utf-8');
      });
