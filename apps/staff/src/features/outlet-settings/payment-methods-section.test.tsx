// @vitest-environment jsdom
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { issueMockBoSession } from '../../../mocks/backoffice';
import { fail } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { SETTINGS_SECTIONS } from './sections/registry';

interface RecordedPatch {
  path: string;
  body: Promise<unknown>;
}

const patches: RecordedPatch[] = [];
const record = ({ request }: { request: Request }) => {
  if (request.method !== 'PATCH') return;
  patches.push({
    path: new URL(request.url).pathname,
    body: request.clone().json(),
  });
};
afterEach(() => {
  mockServer.events.removeListener('request:start', record);
  patches.length = 0;
});

async function open(email: string, outletId: string = I.outlet.A_SNP) {
  await startBoSession(issueMockBoSession(email, 'A'));
  mockServer.events.on('request:start', record);
  renderApp(`/backoffice/outlets/${outletId}/settings`);
  const region = await screen.findByRole('region', { name: 'Metode bayar' });
  await within(region).findByRole('group', { name: 'Tunai' });
  return { user: userEvent.setup(), region };
}

const card = (region: HTMLElement, name: string) => within(region).getByRole('group', { name });

describe('bagian metode bayar di setelan outlet [CORE_POS-006 AC4]', () => {
  it('glob `./*.section.tsx` memuat bagian metode bayar setelah pajak', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.title])).toEqual([
      ['pajak', 'Pajak & service charge'],
      ['metode-bayar', 'Metode bayar'],
      ['profil', 'Profil & struk'],
      ['shift', 'Shift & kas'],
    ]);
  });

  it('bawaan: Tunai terkunci aktif + keterangan offline tanpa wajib referensi; QRIS/EDC/ojol punya wajib referensi', async () => {
    const { region } = await open('rina@kota.id');

    const cash = card(region, 'Tunai');
    const cashActive = within(cash).getByRole<HTMLButtonElement>('switch', { name: 'Aktif' });
    expect(cashActive.getAttribute('aria-checked')).toBe('true');
    expect(cashActive.disabled).toBe(true);
    expect(within(cash).getByText('Selalu aktif untuk mode offline')).toBeTruthy();
    expect(within(cash).queryByRole('switch', { name: 'Wajib no. referensi' })).toBeNull();

    for (const [name, active, ref] of [
      ['QRIS', 'true', 'true'],
      ['EDC', 'true', 'true'],
      ['GoFood', 'false', 'true'],
      ['GrabFood', 'false', 'true'],
      ['ShopeeFood', 'false', 'true'],
    ] as const) {
      const c = card(region, name);
      expect(within(c).getByRole('switch', { name: 'Aktif' }).getAttribute('aria-checked')).toBe(
        active,
      );
      expect(
        within(c).getByRole('switch', { name: 'Wajib no. referensi' }).getAttribute('aria-checked'),
      ).toBe(ref);
    }

    expect(
      within(region).getByRole<HTMLButtonElement>('button', { name: 'Simpan metode bayar' })
        .disabled,
    ).toBe(true);
    expect(within(region).queryByText(/midtrans|xendit|api key|server key/i)).toBeNull();
  });

  it('Owner simpan perubahan QRIS, EDC (trim label + wajib referensi), GoFood → PATCH per metode berubah saja', async () => {
    const { user, region } = await open('rina@kota.id');

    await user.click(within(card(region, 'QRIS')).getByRole('switch', { name: 'Aktif' }));

    const edc = card(region, 'EDC');
    await user.click(within(edc).getByRole('switch', { name: 'Wajib no. referensi' }));
    const edcLabel = within(edc).getByLabelText('Label');
    await user.clear(edcLabel);
    await user.type(edcLabel, '  Kartu Debit  ');

    await user.click(within(card(region, 'GoFood')).getByRole('switch', { name: 'Aktif' }));

    // Keyboard toggle (Space) pada GrabFood lalu kembalikan lagi → tidak ikut di-PATCH.
    const grabSwitch = within(card(region, 'GrabFood')).getByRole('switch', { name: 'Aktif' });
    grabSwitch.focus();
    await user.keyboard(' ');
    expect(grabSwitch.getAttribute('aria-checked')).toBe('true');
    await user.keyboard('{Enter}');
    expect(grabSwitch.getAttribute('aria-checked')).toBe('false');

    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan metode bayar',
    });
    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);

    expect((await within(region).findByRole('status')).textContent).toBe(
      'Setelan metode bayar tersimpan.',
    );
    expect(patches).toHaveLength(3);
    const bodies = await Promise.all(patches.map((p) => p.body));
    expect(bodies).toEqual([
      { isActive: false },
      { requiresReference: false, label: 'Kartu Debit' },
      { isActive: true },
    ]);
    for (const p of patches) {
      expect(p.path).toMatch(new RegExp(`^/api/outlets/${I.outlet.A_SNP}/payment-methods/`));
    }
    expect(within(region).getByRole('group', { name: 'Kartu Debit' })).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);
  });

  it('validasi label memakai skema kontrak: kosong & >30 karakter ditolak; 30 karakter valid', async () => {
    const { user, region } = await open('rina@kota.id');
    const saveBtn = within(region).getByRole<HTMLButtonElement>('button', {
      name: 'Simpan metode bayar',
    });
    const qrisLabel = within(card(region, 'QRIS')).getByLabelText('Label');

    await user.clear(qrisLabel);
    await user.type(qrisLabel, '   ');
    expect(qrisLabel.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Label wajib diisi.')).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    await user.clear(qrisLabel);
    await user.type(qrisLabel, 'a'.repeat(31));
    expect(qrisLabel.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Maksimal 30 karakter.')).toBeTruthy();
    expect(saveBtn.disabled).toBe(true);

    await user.clear(qrisLabel);
    await user.type(qrisLabel, ` ${'b'.repeat(30)} `);
    expect(qrisLabel.getAttribute('aria-invalid')).toBe('false');
    expect(saveBtn.disabled).toBe(false);
  });

  it('menangani 4xx server (CASH_ALWAYS_ACTIVE, NOT_APPLICABLE, VALIDATION, FORBIDDEN, NOT_FOUND)', async () => {
    const { user, region } = await open('rina@kota.id');
    const cashLabel = within(card(region, 'Tunai')).getByLabelText('Label');
    const saveBtn = within(region).getByRole('button', { name: 'Simpan metode bayar' });

    const cases = [
      ['CASH_ALWAYS_ACTIVE', /Tunai selalu aktif untuk mode offline/],
      ['NOT_APPLICABLE', /wajib no\. referensi tidak berlaku untuk metode tunai/],
      ['VALIDATION', /Data yang dikirim tidak valid/],
      ['FORBIDDEN', /tidak punya izin/],
      ['NOT_FOUND', /tidak ditemukan/],
    ] as const;

    for (const [idx, [code, expected]] of cases.entries()) {
      mockServer.use(
        http.patch('/api/outlets/:outletId/payment-methods/:methodId', () =>
          code === 'VALIDATION' ? fail('VALIDATION', { issues: [] }) : fail(code),
        ),
      );
      await user.clear(cashLabel);
      await user.type(cashLabel, `Cash ${String(idx)}`);
      await user.click(saveBtn);
      expect((await within(region).findByRole('alert')).textContent).toMatch(expected);
    }
  });

  it('gagal di tengah penyimpanan banyak metode → yang sudah sukses tidak dikirim ulang', async () => {
    const { user, region } = await open('rina@kota.id');
    let attempt = 0;
    mockServer.use(
      http.patch('/api/outlets/:outletId/payment-methods/:methodId', () => {
        attempt += 1;
        if (attempt === 2)
          return HttpResponse.json({ code: 'INTERNAL', message: 'err' }, { status: 500 });
        return undefined; // teruskan ke handler default
      }),
    );

    await user.click(within(card(region, 'QRIS')).getByRole('switch', { name: 'Aktif' }));
    await user.click(within(card(region, 'GoFood')).getByRole('switch', { name: 'Aktif' }));
    await user.click(within(region).getByRole('button', { name: 'Simpan metode bayar' }));

    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /Server sedang bermasalah/,
    );
    expect(patches).toHaveLength(2);

    // Coba lagi: hanya GoFood yang belum tersimpan dikirim ulang (1 PATCH, bukan 2).
    patches.length = 0;
    await user.click(within(region).getByRole('button', { name: 'Simpan metode bayar' }));
    expect((await within(region).findByRole('status')).textContent).toBe(
      'Setelan metode bayar tersimpan.',
    );
    expect(patches).toHaveLength(1);
    expect(await patches[0]?.body).toEqual({ isActive: true });
  });

  it('Manager (canEdit false) → hanya-baca: sakelar & label nonaktif, tanpa tombol Simpan', async () => {
    const { region } = await open('mila@kota.id');
    expect(within(region).getByRole('note').textContent).toMatch(/Hanya-baca/);
    for (const sw of within(region).getAllByRole('switch')) {
      expect(sw.matches(':disabled')).toBe(true);
    }
    for (const input of within(region).getAllByLabelText('Label')) {
      expect(input.matches(':disabled')).toBe(true);
    }
    expect(within(region).queryByRole('button', { name: 'Simpan metode bayar' })).toBeNull();
  });

  it('metode jenis transfer tampil dengan keterangan Transfer bank & wajib referensi', async () => {
    mockServer.use(
      http.get('/api/outlets/:outletId/payment-methods', () =>
        HttpResponse.json({
          canEdit: true,
          methods: [
            {
              id: '0193f000-0000-7000-8000-00000000c001',
              code: 'transfer_bca',
              kind: 'transfer',
              label: 'Transfer BCA',
              isActive: true,
              requiresReference: true,
            },
          ],
        }),
      ),
    );
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    renderApp(`/backoffice/outlets/${I.outlet.A_SNP}/settings`);
    const region = await screen.findByRole('region', { name: 'Metode bayar' });
    const trf = await within(region).findByRole('group', { name: 'Transfer BCA' });
    expect(within(trf).getByText('Transfer bank')).toBeTruthy();
    expect(
      within(trf).getByRole('switch', { name: 'Wajib no. referensi' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('galat muat awal → tampil pesan & tombol Coba lagi berhasil memuat ulang', async () => {
    let first = true;
    mockServer.use(
      http.get('/api/outlets/:outletId/payment-methods', () => {
        if (!first) return undefined;
        first = false;
        return HttpResponse.json({ code: 'INTERNAL', message: 'boom' }, { status: 500 });
      }),
    );
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    renderApp(`/backoffice/outlets/${I.outlet.A_SNP}/settings`);
    const region = await screen.findByRole('region', { name: 'Metode bayar' });
    expect((await within(region).findByRole('alert')).textContent).toMatch(
      /Server sedang bermasalah/,
    );
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Coba lagi' }));
    await waitFor(() => {
      expect(within(region).getByRole('group', { name: 'Tunai' })).toBeTruthy();
    });
  });
});
