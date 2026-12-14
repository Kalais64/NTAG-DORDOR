// @vitest-environment jsdom
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { issueMockBoSession } from '../../../mocks/backoffice';
import { fail } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { SETTINGS_SECTIONS } from './sections/registry';
import { parseShiftRupiah } from './sections/shift.section';

interface RecordedPut {
  path: string;
  body: Promise<unknown>;
}

const puts: RecordedPut[] = [];
const record = ({ request }: { request: Request }) => {
  if (request.method !== 'PUT') return;
  puts.push({
    path: new URL(request.url).pathname,
    body: request.clone().json(),
  });
};
afterEach(() => {
  mockServer.events.removeListener('request:start', record);
  puts.length = 0;
});

async function open(email: string, outletId: string = I.outlet.A_SNP) {
  await startBoSession(issueMockBoSession(email, 'A'));
  mockServer.events.on('request:start', record);
  renderApp(`/backoffice/outlets/${outletId}/settings`);
  const region = await screen.findByRole('region', { name: 'Shift & kas' });
  await within(region).findByLabelText('Kas awal default');
  return { user: userEvent.setup(), region };
}

describe('parseShiftRupiah & registry [CORE_SHIFT-002]', () => {
  it('glob `./*.section.tsx` memuat bagian shift', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.title])).toContainEqual(['shift', 'Shift & kas']);
  });

  it('parseShiftRupiah memformat ribuan dan menolak negatif / >Rp100.000.000 / non-integer', () => {
    expect(parseShiftRupiah('200000')).toEqual({
      value: 200_000n,
      error: null,
      formatted: 'Rp200.000',
    });
    expect(parseShiftRupiah('Rp100.000.000')).toEqual({
      value: 100_000_000n,
      error: null,
      formatted: 'Rp100.000.000',
    });
    expect(parseShiftRupiah('0')).toEqual({ value: 0n, error: null, formatted: 'Rp0' });
    expect(parseShiftRupiah('-1').value).toBeNull();
    expect(parseShiftRupiah('-1').error).toMatch(/tidak boleh negatif/);
    expect(parseShiftRupiah('100000001').value).toBeNull();
    expect(parseShiftRupiah('100000001').error).toMatch(/Maksimal Rp100\.000\.000/);
    expect(parseShiftRupiah('12,5').value).toBeNull();
    expect(parseShiftRupiah('').value).toBeNull();
  });
});

describe('bagian shift & kas di setelan outlet [CORE_SHIFT-002 AC4]', () => {
  it('bawaan berformat Rupiah, sakelar hitung buta + penjelasan, keterangan berlaku untuk shift berikutnya', async () => {
    const { region } = await open('rina@kota.id');

    expect(within(region).getByLabelText<HTMLInputElement>('Kas awal default').value).toBe('Rp0');
    expect(within(region).getByLabelText<HTMLInputElement>('Toleransi selisih kas').value).toBe(
      'Rp10.000',
    );
    expect(
      within(region).getByLabelText<HTMLInputElement>('Batas kas keluar tanpa persetujuan').value,
    ).toBe('Rp100.000');
    expect(
      within(region)
        .getByRole('switch', { name: 'Hitung buta saat tutup shift' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(region).getByText(/tanpa melihat saldo kas menurut sistem terlebih dahulu/),
    ).toBeTruthy();
    expect(within(region).getByLabelText<HTMLInputElement>('Jeda tutup hari otomatis').value).toBe(
      '60',
    );
    expect(within(region).getByText(/Berlaku untuk shift berikutnya/)).toBeTruthy();
    expect(
      within(region).getByRole<HTMLButtonElement>('button', { name: 'Simpan setelan shift' })
        .disabled,
    ).toBe(true);
  });

  it('Owner simpan nilai AC1 (Rp200.000, Rp5.000, Rp50.000, hitung buta false, jeda 30 mnt) → PUT seluruh setelan', async () => {
    const { user, region } = await open('rina@kota.id');

    const opening = within(region).getByLabelText<HTMLInputElement>('Kas awal default');
    await user.clear(opening);
    await user.type(opening, '200000');
    expect(opening.value).toBe('Rp200.000');

    const tol = within(region).getByLabelText<HTMLInputElement>('Toleransi selisih kas');
    await user.clear(tol);
    await user.type(tol, '5000');
    expect(tol.value).toBe('Rp5.000');

    const limit = within(region).getByLabelText<HTMLInputElement>(
      'Batas kas keluar tanpa persetujuan',
    );
    await user.clear(limit);
    await user.type(limit, '50000');
    expect(limit.value).toBe('Rp50.000');

    await user.click(within(region).getByRole('switch', { name: 'Hitung buta saat tutup shift' }));

    const delay = within(region).getByLabelText<HTMLInputElement>('Jeda tutup hari otomatis');
    await user.clear(delay);
    await user.type(delay, '30');

    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan setelan shift',
    });
    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);

    expect((await within(region).findByRole('status')).textContent).toMatch(
      /Berlaku untuk shift berikutnya/,
    );
    const put = puts.find((p) => p.path === `/api/outlets/${I.outlet.A_SNP}/shift-settings`);
    expect(await put?.body).toEqual({
      defaultOpeningFloat: 200_000,
      cashVarianceTolerance: 5_000,
      cashOutApprovalLimit: 50_000,
      blindClose: false,
      dayAutoCloseDelayMinutes: 30,
    });
    expect(saveBtn.disabled).toBe(true);
  });

  it('validasi batas kontrak: toleransi -1, batas Rp100.000.001, jeda 400 mnt → pesan & Simpan nonaktif', async () => {
    const { region } = await open('rina@kota.id');
    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan setelan shift',
    });

    const tol = within(region).getByLabelText<HTMLInputElement>('Toleransi selisih kas');
    fireEvent.change(tol, { target: { value: '-1' } });
    expect(tol.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText(/tidak boleh negatif/)).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(tol, { target: { value: '10000' } });

    const limit = within(region).getByLabelText<HTMLInputElement>(
      'Batas kas keluar tanpa persetujuan',
    );
    fireEvent.change(limit, { target: { value: '100000001' } });
    expect(limit.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText(/Maksimal Rp100\.000\.000/)).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(limit, { target: { value: '100000000' } });
    expect(limit.getAttribute('aria-invalid')).toBe('false');

    const delay = within(region).getByLabelText<HTMLInputElement>('Jeda tutup hari otomatis');
    fireEvent.change(delay, { target: { value: '400' } });
    expect(delay.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText(/0–360 menit/)).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(delay, { target: { value: '360' } });
    expect(delay.getAttribute('aria-invalid')).toBe('false');
    expect(saveBtn.disabled).toBe(false);
  });

  it('menangani galat server (403 FORBIDDEN, 409 OUTLET_NOT_READY)', async () => {
    const { user, region } = await open('rina@kota.id');
    const delay = within(region).getByLabelText('Jeda tutup hari otomatis');
    await user.clear(delay);
    await user.type(delay, '45');

    mockServer.use(http.put('/api/outlets/:outletId/shift-settings', () => fail('FORBIDDEN')));
    await user.click(within(region).getByRole('button', { name: 'Simpan setelan shift' }));
    expect((await within(region).findByRole('alert')).textContent).toMatch(/tidak punya izin/);

    mockServer.use(
      http.put('/api/outlets/:outletId/shift-settings', () => fail('OUTLET_NOT_READY')),
    );
    await user.click(within(region).getByRole('button', { name: 'Simpan setelan shift' }));
    expect((await within(region).findByRole('alert')).textContent).toMatch(/Outlet belum siap/);
  });

  it('Manager (canEdit false) → hanya-baca: semua isian & sakelar nonaktif, tanpa tombol Simpan', async () => {
    const { region } = await open('mila@kota.id');
    expect(within(region).getByRole('note').textContent).toMatch(/Hanya-baca/);
    expect(within(region).getByLabelText('Kas awal default').matches(':disabled')).toBe(true);
    expect(within(region).getByLabelText('Toleransi selisih kas').matches(':disabled')).toBe(true);
    expect(
      within(region).getByLabelText('Batas kas keluar tanpa persetujuan').matches(':disabled'),
    ).toBe(true);
    expect(
      within(region)
        .getByRole('switch', { name: 'Hitung buta saat tutup shift' })
        .matches(':disabled'),
    ).toBe(true);
    expect(within(region).getByLabelText('Jeda tutup hari otomatis').matches(':disabled')).toBe(
      true,
    );
    expect(within(region).queryByRole('button', { name: 'Simpan setelan shift' })).toBeNull();
  });

  it('galat muat awal → pesan & tombol Coba lagi berhasil memuat ulang', async () => {
    let first = true;
    mockServer.use(
      http.get('/api/outlets/:outletId/shift-settings', () => {
        if (!first) return undefined;
        first = false;
        return HttpResponse.json({ code: 'INTERNAL', message: 'boom' }, { status: 500 });
      }),
    );
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    renderApp(`/backoffice/outlets/${I.outlet.A_SNP}/settings`);
    const region = await screen.findByRole('region', { name: 'Shift & kas' });
    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /Server sedang bermasalah/,
    );
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Coba lagi' }));
    await waitFor(() => {
      expect(within(region).getByLabelText<HTMLInputElement>('Kas awal default').value).toBe('Rp0');
    });
  });
});
