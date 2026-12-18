// @vitest-environment jsdom
import {
  CSV_MAX_BYTES,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  PERMISSION,
  toCsv,
} from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { issueMockBoSession, revokeMockPermission } from '../../../mocks/backoffice';
import { mockServer } from '../../../mocks/node';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { CSV_DELIMITER_KEY } from './catalog-api';

afterEach(() => {
  localStorage.removeItem(CSV_DELIMITER_KEY);
  vi.restoreAllMocks();
});

async function openCatalog(email = 'rina@kota.id') {
  await startBoSession(issueMockBoSession(email, 'A'));
  const router = renderApp('/backoffice/catalog');
  await screen.findByRole('heading', { name: 'Modifier (modifier.csv)' });
  return { user: userEvent.setup(), router };
}

const section = (name: string) => screen.getByRole('region', { name });
const csvFile = (name: string, content: string) => new File([content], name, { type: 'text/csv' });

describe('halaman katalog CSV backoffice [CORE_CATALOG-002 AC5]', () => {
  it('dasbor menampilkan tautan "Katalog" untuk pemilik izin catalog.manage', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    const router = renderApp('/backoffice');
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Katalog' }));
    expect(await screen.findByRole('heading', { name: 'Katalog' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice/catalog');
  });

  it('tanpa izin catalog.manage → pesan izin di /backoffice/catalog & tanpa tautan Katalog di dasbor', async () => {
    revokeMockPermission(PERMISSION.catalogManage, 'mila@kota.id', I.outlet.A_SNP);
    await startBoSession(issueMockBoSession('mila@kota.id', 'A'));
    const router = renderApp('/backoffice/catalog');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /tidak punya izin mengelola katalog/,
    );
    await userEvent.setup().click(screen.getByRole('link', { name: 'Dasbor' }));
    expect(await screen.findByRole('link', { name: 'Setelan outlet' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
    expect(screen.queryByRole('link', { name: 'Katalog' })).toBeNull();
  });

  it('urutan petunjuk "modifier dulu, lalu menu" & pilihan pemisah diingat perangkat saat unduh', async () => {
    const { user } = await openCatalog();
    expect(screen.getByText(/modifier dulu, lalu menu/i)).toBeTruthy();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      'Format & urutan impor',
      'Modifier (modifier.csv)',
      'Menu (menu.csv)',
    ]);

    const urls: string[] = [];
    mockServer.events.on('request:start', ({ request }) => {
      if (request.url.includes('/catalog/export/')) urls.push(request.url);
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const excel = screen.getByRole('radio', { name: 'Excel Indonesia (;)' });
    const sheets = screen.getByRole('radio', { name: 'Google Sheets (,)' });
    expect(excel.getAttribute('aria-checked')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Unduh menu.csv' }));
    await waitFor(() => {
      expect(urls.at(-1)).toContain('/api/catalog/export/menu.csv?delimiter=semicolon');
    });

    await user.click(sheets);
    expect(sheets.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(CSV_DELIMITER_KEY)).toBe('comma');

    await user.click(screen.getByRole('button', { name: 'Unduh modifier.csv' }));
    await waitFor(() => {
      expect(urls.at(-1)).toContain('/api/catalog/export/modifier.csv?delimiter=comma');
    });
    mockServer.events.removeAllListeners();
  });

  it('pratinjau galat per baris (MIN_SELECT_UNSATISFIABLE) menonaktifkan Terapkan; berkas valid mengaktifkannya lalu menerapkan', async () => {
    const { user } = await openCatalog();
    const modBox = section('Modifier (modifier.csv)');
    const applyBtn = within(modBox).getByRole('button', { name: 'Terapkan' });
    expect(applyBtn.hasAttribute('disabled')).toBe(true);

    // 1) Unggah modifier dengan galat MIN_SELECT_UNSATISFIABLE → tabel baris/kolom/kode, Terapkan tetap nonaktif.
    const badMod = toCsv([
      MODIFIER_CSV_COLUMNS,
      ['', 'Extra Shot', '2', '2', '1', '1', '', '1 Shot', '5000', 'tidak', '1', 'active'],
    ]);
    const input = within(modBox).getByLabelText('Unggah modifier.csv');
    expect(input.getAttribute('accept')).toBe('.csv,text/csv');
    await user.upload(input, csvFile('modifier.csv', badMod));

    expect(await within(modBox).findByText('MIN_SELECT_UNSATISFIABLE')).toBeTruthy();
    expect(within(modBox).getByRole('table').textContent).toContain('min_select');
    expect(applyBtn.hasAttribute('disabled')).toBe(true);

    // 2) Unggah ulang berkas valid (nama sama) → ringkasan pratinjau + Terapkan aktif → klik Terapkan → hasil ringkas.
    const goodMod = toCsv([
      MODIFIER_CSV_COLUMNS,
      ['G10001', 'Level Es', '1', '1', '1', '1', 'O10001', 'Normal Ice', '0', 'ya', '1', 'active'],
      ['', 'Gula', '1', '1', '1', '2', '', 'Normal Sugar', '0', 'ya', '1', 'active'],
    ]);
    await user.upload(input, csvFile('modifier.csv', goodMod));
    expect(await within(modBox).findByText(/siap diterapkan/)).toBeTruthy();
    expect(applyBtn.hasAttribute('disabled')).toBe(false);

    await user.click(applyBtn);
    expect(await within(modBox).findByText(/berhasil diterapkan/)).toBeTruthy();
    const status = within(modBox).getByRole('status');
    expect(status.textContent).toMatch(/Dibuat1.*Diubah0.*Diarsipkan0.*Dilewati1/);
    expect(applyBtn.hasAttribute('disabled')).toBe(true);
  });

  it('galat header, ukuran >1 MB, Manager per outlet (403), dan jaringan putus saat terapkan', async () => {
    const { user } = await openCatalog();
    const menuBox = section('Menu (menu.csv)');
    const input = within(menuBox).getByLabelText('Unggah menu.csv');
    const applyBtn = within(menuBox).getByRole('button', { name: 'Terapkan' });

    // 400 CSV_HEADER_INVALID
    await user.upload(input, csvFile('menu.csv', 'category,product\r\nKopi,Latte'));
    expect((await within(menuBox).findByRole('alert')).textContent).toMatch(
      /Header CSV tidak sesuai/,
    );
    expect(applyBtn.hasAttribute('disabled')).toBe(true);

    // >1 MB dicegah sebelum unggah
    const big = new File([new Uint8Array(CSV_MAX_BYTES + 1)], 'besar.csv', { type: 'text/csv' });
    await user.upload(input, big);
    expect((await within(menuBox).findByRole('alert')).textContent).toMatch(/terlalu besar/);
    expect(applyBtn.hasAttribute('disabled')).toBe(true);

    // Berkas valid lalu jaringan putus saat Terapkan → pesan jaringan, pratinjau tetap siap dicoba lagi.
    const validMenu = toCsv([
      MENU_CSV_COLUMNS,
      ['', 'Kopi', 'Es Kopi Susu', 'Regular', '25000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    await user.upload(input, csvFile('menu.csv', validMenu));
    await within(menuBox).findByText(/siap diterapkan/);
    // Dari pratinjau siap, berkas CP1252 ("Café" = 0xE9) dikirim sebagai byte mentah → ditolak server, bukan diganti U+FFFD.
    const cp1252 = new TextEncoder()
      .encode(
        toCsv([
          MENU_CSV_COLUMNS,
          ['', 'Kopi', 'Caf?', 'Regular', '25000', 'ya', 'ya', 'ya', '', '1', 'active'],
        ]),
      )
      .map((b) => (b === 0x3f ? 0xe9 : b));
    await user.upload(input, new File([cp1252], 'menu.csv', { type: 'text/csv' }));
    expect((await within(menuBox).findByRole('alert')).textContent).toMatch(/bukan UTF-8/);
    expect(applyBtn.hasAttribute('disabled')).toBe(true);

    expect(within(menuBox).queryByText(/siap diterapkan/)).toBeNull();
    await user.upload(input, csvFile('menu.csv', validMenu));
    await within(menuBox).findByText(/siap diterapkan/);
    mockServer.use(http.post('/api/catalog/import/menu', () => HttpResponse.error()));
    await user.click(applyBtn);
    expect((await within(menuBox).findByRole('alert')).textContent).toMatch(
      /Server tidak menjawab/,
    );
    expect(applyBtn.hasAttribute('disabled')).toBe(false);
  });

  it('Manager per outlet (Mila) ditolak 403 saat mengunduh atau mengunggah', async () => {
    const { user } = await openCatalog('mila@kota.id');
    const menuBox = section('Menu (menu.csv)');
    await user.click(within(menuBox).getByRole('button', { name: 'Unduh menu.csv' }));
    expect((await within(menuBox).findByRole('alert')).textContent).toMatch(/seluruh brand/);
  });
});
