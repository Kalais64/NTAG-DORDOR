// @vitest-environment jsdom
import {
  API_PREFIX,
  AUTH_SCHEME,
  CSV_ROW_ERROR_CODES,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  parseCsv,
  toCsv,
} from '@seduhin/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expireMockBoAccess, issueMockBoSession } from '../../../mocks/backoffice';
import '../../../test/harness';
import { ApiFailure, apiBaseUrl } from '../../lib/api';
import { boDb, startBoSession } from '../backoffice-auth/bo-session';
import {
  CSV_DELIMITER_KEY,
  csvErrorText,
  exportCatalogCsv,
  extractRowErrors,
  importCatalogCsv,
  readSavedDelimiter,
  ROW_ERROR_TEXT,
  saveDelimiter,
  triggerCsvDownload,
} from './catalog-api';

const decodeRaw = (bytes: Uint8Array) =>
  new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
/** Berkas seperti hasil `<input type="file">` (Blob byte mentah, bukan string). */
const csvFile = (body: string | Uint8Array<ArrayBuffer>, type = 'text/csv') =>
  new File([body], 'katalog.csv', { type });

afterEach(() => {
  localStorage.removeItem(CSV_DELIMITER_KEY);
  vi.restoreAllMocks();
});

describe('klien API CSV katalog [CORE_CATALOG-002]', () => {
  it('pemetaan ROW_ERROR_TEXT mencakup seluruh kode galat kontrak', () => {
    for (const code of CSV_ROW_ERROR_CODES) expect(ROW_ERROR_TEXT[code].length).toBeGreaterThan(5);
  });

  it('pemisah CSV diingat perangkat (default semicolon, abaikan nilai tak sah)', () => {
    expect(readSavedDelimiter()).toBe('semicolon');
    saveDelimiter('comma');
    expect(readSavedDelimiter()).toBe('comma');
    localStorage.setItem(CSV_DELIMITER_KEY, 'tab');
    expect(readSavedDelimiter()).toBe('semicolon');
  });

  it('ekspor & impor roundtrip (UTF-8 BOM terjaga; dryRun tidak mengubah data; terapkan menyimpan)', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    const exp = await exportCatalogCsv('menu', 'semicolon');
    expect(exp.filename).toBe('menu.csv');
    expect([...exp.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const expText = decodeRaw(exp.bytes);
    const parsed = parseCsv(expText);
    expect(parsed.ok && parsed.delimiter).toBe('semicolon');

    // Impor apa adanya → semua dilewati, applied: false.
    const same = await importCatalogCsv('menu', csvFile(exp.bytes), false);
    expect(same).toEqual({
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 2 },
    });

    // Ubah harga Large & tambah varian baru.
    const edited = toCsv(
      [
        MENU_CSV_COLUMNS,
        [
          'V10001',
          'Kopi',
          'Aren Palm Latte',
          'Regular',
          '32000',
          'ya',
          'ya',
          'ya',
          'G10001',
          '1',
          'active',
        ],
        [
          'V10002',
          'Kopi',
          'Aren Palm Latte',
          'Large',
          '39.000',
          'tidak',
          'ya',
          'ya',
          'G10001',
          '1',
          'active',
        ],
        ['', 'Kopi', 'Es Kopi Susu', 'Regular', '25000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ],
      'semicolon',
    );
    const preview = await importCatalogCsv('menu', csvFile(edited), true);
    expect(preview).toEqual({
      applied: false,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });
    // dryRun tidak mengubah katalog di server.
    const afterDry = decodeRaw((await exportCatalogCsv('menu', 'comma')).bytes);
    expect(afterDry).not.toContain('Es Kopi Susu');

    const applied = await importCatalogCsv('menu', csvFile(edited), false);
    expect(applied).toEqual({
      applied: true,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });
    const afterApply = decodeRaw((await exportCatalogCsv('menu', 'comma')).bytes);
    expect(afterApply).toContain('Es Kopi Susu');
    expect(afterApply).toContain('39000');
  });

  it('access token habis saat ekspor → refresh sekali lalu ulang otomatis', async () => {
    const first = issueMockBoSession('rina@kota.id', 'A');
    await startBoSession(first);
    expireMockBoAccess();
    const exp = await exportCatalogCsv('modifier', 'comma');
    expect(exp.filename).toBe('modifier.csv');
    expect(decodeRaw(exp.bytes)).toContain('Level Es');
    expect((await boDb.refresh.get('self'))?.refreshToken).not.toBe(first.refreshToken);
  });

  it('422 CSV_INVALID: modifier MIN_SELECT_UNSATISFIABLE & menu PRICE_INVALID/GROUP_CODE_UNKNOWN', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    const badMod = toCsv([
      MODIFIER_CSV_COLUMNS,
      ['', 'Extra Shot', '2', '2', '1', '1', '', '1 Shot', '5000', 'tidak', '1', 'active'],
    ]);
    const modErr: unknown = await importCatalogCsv('modifier', csvFile(badMod), true).catch(
      (e: unknown) => e,
    );
    expect(extractRowErrors(modErr)).toEqual([
      { row: 2, column: 'min_select', code: 'MIN_SELECT_UNSATISFIABLE' },
    ]);

    const badMenu = toCsv([
      MENU_CSV_COLUMNS,
      ['V99999', 'Kopi', 'Latte', 'Regular', '32.5', 'ya', 'ya', 'ya', 'G99999', '1', 'active'],
    ]);
    const menuErr: unknown = await importCatalogCsv('menu', csvFile(badMenu), true).catch(
      (e: unknown) => e,
    );
    expect(extractRowErrors(menuErr)?.map((x) => x.code)).toEqual([
      'SKU_NOT_FOUND',
      'PRICE_INVALID',
      'GROUP_CODE_UNKNOWN',
    ]);
  });

  it('400 CSV_HEADER_INVALID & 403 FORBIDDEN (Manager per outlet)', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    const badHdr: unknown = await importCatalogCsv(
      'menu',
      csvFile('category,product\r\nKopi,Latte'),
      true,
    ).catch((e: unknown) => e);
    expect(badHdr instanceof ApiFailure && badHdr.code).toBe('CSV_HEADER_INVALID');
    expect(csvErrorText(badHdr, 'menu')).toContain('sku');

    await startBoSession(issueMockBoSession('mila@kota.id', 'A'));
    const forb: unknown = await exportCatalogCsv('menu', 'semicolon').catch((e: unknown) => e);
    expect(forb instanceof ApiFailure && forb.status).toBe(403);
    expect(csvErrorText(forb, 'menu')).toMatch(/seluruh brand/);
  });

  it('berkas bukan UTF-8 (CP1252 "Café", byte 0xE9) ditolak 400 CSV_HEADER_INVALID, tidak diganti U+FFFD', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    const utf8 = new TextEncoder().encode(
      toCsv([
        MENU_CSV_COLUMNS,
        ['', 'Kopi', 'Caf?', 'Regular', '25000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ]),
    );
    const cp1252 = utf8.map((b) => (b === 0x3f ? 0xe9 : b)); // '?' → 0xE9 ("é" di CP1252)
    expect([...cp1252]).toContain(0xe9);
    const err: unknown = await importCatalogCsv('menu', csvFile(cp1252), true).catch(
      (e: unknown) => e,
    );
    expect(err instanceof ApiFailure && err.status).toBe(400);
    expect(err instanceof ApiFailure && err.code).toBe('CSV_HEADER_INVALID');
    expect(csvErrorText(err, 'menu')).toMatch(/bukan UTF-8/);
    // Berkas yang sama dalam UTF-8 sah (Café = C3 A9) diterima.
    const ok = new TextEncoder().encode(new TextDecoder().decode(utf8).replace('Caf?', 'Café'));
    await expect(importCatalogCsv('menu', csvFile(ok), true)).resolves.toMatchObject({
      applied: false,
      summary: { created: 1 },
    });
  });

  it('File.type kosong / application/vnd.ms-excel tetap dikirim sebagai text/csv; media type lain 400 VALIDATION', async () => {
    const session = issueMockBoSession('rina@kota.id', 'A');
    await startBoSession(session);
    const hdr = toCsv([MENU_CSV_COLUMNS]);
    for (const type of ['', 'application/vnd.ms-excel'])
      await expect(importCatalogCsv('menu', csvFile(hdr, type), true)).resolves.toMatchObject({
        applied: false,
      });
    const res = await fetch(`${apiBaseUrl()}${API_PREFIX}/catalog/import/menu?dryRun=true`, {
      method: 'POST',
      headers: {
        Authorization: `${AUTH_SCHEME.bearer} ${session.accessToken}`,
        'Content-Type': 'text/plain',
      },
      body: hdr,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'VALIDATION' });
  });

  it('triggerCsvDownload menempelkan tautan ke DOM & menunda revokeObjectURL (aman Safari iPad)', () => {
    vi.useFakeTimers();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-csv');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    triggerCsvDownload('menu.csv', '\uFEFFa,b\r\n');
    expect(createUrl).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(revokeUrl).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revokeUrl).toHaveBeenCalledWith('blob:mock-csv');
    vi.useRealTimers();
  });
});
