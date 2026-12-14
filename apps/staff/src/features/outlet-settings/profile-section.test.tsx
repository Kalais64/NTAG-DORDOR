// @vitest-environment jsdom
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { issueMockBoSession } from '../../../mocks/backoffice';
import { fail } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import {
  setMockDayCutoffRecentlyChanged,
  setMockOutletStatus,
} from '../../../mocks/outlet-settings';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { formatBusinessDate, formatReceiptPreview } from './sections/profile-preview';
import { SETTINGS_SECTIONS } from './sections/registry';

interface RecordedReq {
  method: string;
  path: string;
  body: Promise<unknown>;
}

const requests: RecordedReq[] = [];
const record = ({ request }: { request: Request }) => {
  requests.push({
    method: request.method,
    path: new URL(request.url).pathname,
    body: request.method === 'PATCH' ? request.clone().json() : Promise.resolve(null),
  });
};
afterEach(() => {
  mockServer.events.removeListener('request:start', record);
  requests.length = 0;
});

async function open(email: string, outletId: string = I.outlet.A_SNP) {
  await startBoSession(issueMockBoSession(email, 'A'));
  mockServer.events.on('request:start', record);
  renderApp(`/backoffice/outlets/${outletId}/settings`);
  const region = await screen.findByRole('region', { name: 'Profil & struk' });
  await within(region).findByLabelText('Nama outlet');
  return { user: userEvent.setup(), region };
}

describe('pratinjau struk & registry [CORE_IAM-009 AC4]', () => {
  it('glob `./*.section.tsx` memuat bagian profil', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.title])).toContainEqual([
      'profil',
      'Profil & struk',
    ]);
  });

  it('formatReceiptPreview membungkus baris sesuai 32 / 48 kolom dan formatBusinessDate aman UTC', () => {
    const p32 = formatReceiptPreview(
      {
        name: 'Senopati',
        npwpd: '12.345',
        receiptHeader: 'Jl. Senopati',
        receiptFooter: 'Terima kasih',
      },
      32,
    );
    const p48 = formatReceiptPreview(
      {
        name: 'Senopati',
        npwpd: '12.345',
        receiptHeader: 'Jl. Senopati',
        receiptFooter: 'Terima kasih',
      },
      48,
    );
    expect(p32).toContain('-'.repeat(32));
    expect(p32).not.toContain('-'.repeat(48));
    expect(p48).toContain('-'.repeat(48));
    expect(p32).toContain('NPWPD: 12.345');
    expect(p32).toContain('Terima kasih');
    expect(formatBusinessDate('2026-12-08')).toBe('8 Des 2026');
  });
});

describe('bagian profil & struk di setelan outlet [CORE_IAM-009]', () => {
  it('pratinjau struk 32/48 kolom berubah saat mengetik tanpa request; zona terkunci saat aktif', async () => {
    const { user, region } = await open('rina@kota.id');
    const preview = within(region).getByRole('complementary', { name: 'Pratinjau struk' });
    expect(preview.textContent).toContain('PRATINJAU STRUK · 32 KOLOM');
    expect(preview.textContent).toContain('Senopati');

    const tz = within(region).getByLabelText<HTMLSelectElement>('Zona waktu');
    expect(tz.disabled).toBe(true);
    expect(within(region).getByText(/Zona waktu terkunci karena outlet sudah aktif/)).toBeTruthy();

    const loaded = requests.length;
    const footer = within(region).getByLabelText('Teks kaki struk');
    await user.clear(footer);
    await user.type(footer, 'Sampai jumpa lagi!');
    expect(preview.textContent).toContain('Sampai jumpa lagi!');

    await user.click(within(preview).getByRole('radio', { name: '48 kolom (80 mm)' }));
    expect(preview.textContent).toContain('PRATINJAU STRUK · 48 KOLOM');
    expect(preview.textContent).toContain('-'.repeat(48));
    expect(requests).toHaveLength(loaded);
  });

  it('Owner ubah teks struk, kosongkan NPWPD (null), ubah jam tutup hari → PATCH hanya field berubah + banner dayCutoffNext', async () => {
    const { user, region } = await open('rina@kota.id');

    const npwpd = within(region).getByLabelText('NPWPD');
    await user.clear(npwpd);

    const header = within(region).getByLabelText('Teks kepala struk');
    await user.clear(header);
    await user.type(header, 'KOTA Coffee\nSenopati');

    const cutoff = within(region).getByLabelText('Jam tutup hari');
    await user.clear(cutoff);
    await user.type(cutoff, '03:00');

    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan profil',
    });
    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);

    expect((await within(region).findByRole('status')).textContent).toMatch(
      /Jam tutup hari baru berlaku besok/,
    );
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(patch?.path).toBe(`/api/outlets/${I.outlet.A_SNP}/profile`);
    expect(await patch?.body).toEqual({
      npwpd: null,
      receiptHeader: 'KOTA Coffee\nSenopati',
      dayCutoff: '03:00',
    });

    const banner = within(region).getByRole('group', {
      name: 'Jadwal perubahan jam tutup hari',
    });
    expect(banner.textContent).toMatch(/Jam tutup hari baru berlaku besok/);
    expect(banner.textContent).toContain('03:00');
    expect(banner.textContent).toContain('04:00');
    expect(saveBtn.disabled).toBe(true);

    // Kembalikan jam tutup ke 04:00 (nilai berlaku saat ini) → membatalkan jadwal tertunda.
    await user.clear(cutoff);
    await user.type(cutoff, '04:00');
    await user.click(saveBtn);
    await waitFor(() => {
      expect(
        within(region).queryByRole('group', { name: 'Jadwal perubahan jam tutup hari' }),
      ).toBeNull();
    });
  });

  it('outlet berstatus setup → zona waktu bisa diubah & dikirim di PATCH', async () => {
    setMockOutletStatus(I.outlet.A_SNP, 'setup');
    const { user, region } = await open('rina@kota.id');

    const tz = within(region).getByLabelText<HTMLSelectElement>('Zona waktu');
    expect(tz.disabled).toBe(false);
    await user.selectOptions(tz, 'Asia/Makassar');
    await user.click(within(region).getByRole('button', { name: 'Simpan profil' }));

    expect((await within(region).findByRole('status')).textContent).toBe(
      'Profil & teks struk tersimpan.',
    );
    const patch = requests.find((r) => r.method === 'PATCH');
    expect(await patch?.body).toEqual({ timezone: 'Asia/Makassar' });
  });

  it('validasi kontrak: nama kosong/>80, NPWPD >30, struk >300 kar / >6 baris / U+2028 / ESC, jam tutup >12:00', async () => {
    const { user, region } = await open('rina@kota.id');
    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan profil',
    });

    const name = within(region).getByLabelText('Nama outlet');
    await user.clear(name);
    await user.type(name, '   ');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Nama outlet wajib diisi.')).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(name, { target: { value: 'a'.repeat(81) } });
    expect(within(region).getByText('Maksimal 80 karakter.')).toBeTruthy();
    fireEvent.change(name, { target: { value: 'Senopati' } });

    const npwpd = within(region).getByLabelText('NPWPD');
    fireEvent.change(npwpd, { target: { value: '1'.repeat(31) } });
    expect(npwpd.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Maksimal 30 karakter.')).toBeTruthy();
    fireEvent.change(npwpd, { target: { value: '31.234.567.8-012.000' } });

    const footer = within(region).getByLabelText('Teks kaki struk');
    fireEvent.change(footer, { target: { value: Array(7).fill('baris').join('\n') } });
    expect(footer.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText(/Maksimal 6 baris/)).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    // Pemisah baris Unicode U+2028 juga dihitung lewat countReceiptLines kontrak.
    fireEvent.change(footer, { target: { value: Array(7).fill('x').join('\u2028') } });
    expect(within(region).getByText(/Maksimal 6 baris/)).toBeTruthy();

    fireEvent.change(footer, { target: { value: 'x'.repeat(301) } });
    expect(within(region).getByText('Maksimal 300 karakter.')).toBeTruthy();

    fireEvent.change(footer, { target: { value: `Kopi${String.fromCharCode(0x1b)}@` } });
    expect(within(region).getByText(/Tidak boleh memuat karakter kontrol/)).toBeTruthy();

    fireEvent.change(footer, { target: { value: 'Terima kasih' } });
    expect(footer.getAttribute('aria-invalid')).toBe('false');

    const cutoff = within(region).getByLabelText('Jam tutup hari');
    fireEvent.change(cutoff, { target: { value: '13:00' } });
    expect(cutoff.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText(/00:00–12:00/)).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(cutoff, { target: { value: '12:00' } });
    expect(cutoff.getAttribute('aria-invalid')).toBe('false');
    expect(saveBtn.disabled).toBe(false);
  });

  it('menangani 409 DAY_CUTOFF_RECENTLY_CHANGED dan OUTLET_NOT_IN_SETUP dari server', async () => {
    setMockDayCutoffRecentlyChanged(I.outlet.A_SNP, '2026-12-14');
    const { user, region } = await open('rina@kota.id');

    const cutoff = within(region).getByLabelText('Jam tutup hari');
    await user.clear(cutoff);
    await user.type(cutoff, '03:00');
    await user.click(within(region).getByRole('button', { name: 'Simpan profil' }));
    expect((await within(region).findByRole('alert')).textContent).toMatch(/14 Des 2026/);

    mockServer.use(http.patch('/api/outlets/:outletId/profile', () => fail('OUTLET_NOT_IN_SETUP')));
    await user.click(within(region).getByRole('button', { name: 'Simpan profil' }));
    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /hanya bisa diubah selama outlet berstatus setup/,
    );
  });

  it('Manager (canEdit false) → hanya-baca: isian nonaktif, tanpa tombol Simpan, pratinjau 32/48 tetap bisa diganti', async () => {
    const { user, region } = await open('mila@kota.id');
    expect(within(region).getByRole('note').textContent).toMatch(/Hanya-baca/);
    expect(within(region).getByLabelText('Nama outlet').matches(':disabled')).toBe(true);
    expect(within(region).getByLabelText('Teks kepala struk').matches(':disabled')).toBe(true);
    expect(within(region).getByLabelText('Jam tutup hari').matches(':disabled')).toBe(true);
    expect(within(region).queryByRole('button', { name: 'Simpan profil' })).toBeNull();

    const preview = within(region).getByRole('complementary', { name: 'Pratinjau struk' });
    await user.click(within(preview).getByRole('radio', { name: '48 kolom (80 mm)' }));
    expect(preview.textContent).toContain('PRATINJAU STRUK · 48 KOLOM');
  });

  it('galat muat awal → pesan & tombol Coba lagi berhasil memuat ulang', async () => {
    let first = true;
    mockServer.use(
      http.get('/api/outlets/:outletId/profile', () => {
        if (!first) return undefined;
        first = false;
        return HttpResponse.json({ code: 'INTERNAL', message: 'boom' }, { status: 500 });
      }),
    );
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    renderApp(`/backoffice/outlets/${I.outlet.A_SNP}/settings`);
    const region = await screen.findByRole('region', { name: 'Profil & struk' });
    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /Server sedang bermasalah/,
    );
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Coba lagi' }));
    await waitFor(() => {
      expect(within(region).getByLabelText<HTMLInputElement>('Nama outlet').value).toBe('Senopati');
    });
  });
});
