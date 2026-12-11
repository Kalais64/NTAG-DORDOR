// @vitest-environment jsdom
import { DEFAULT_OUTLET_TAX_SETTINGS } from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { issueMockBoSession } from '../../../mocks/backoffice';
import { mockServer } from '../../../mocks/node';
import { bumpMockTaxSettings } from '../../../mocks/outlet-settings';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';
import { SETTINGS_SECTIONS } from './sections/registry';
import { previewReceipt } from './sections/tax-preview';

const requests: { method: string; path: string; body: Promise<unknown> }[] = [];
const record = ({ request }: { request: Request }) => {
  requests.push({
    method: request.method,
    path: new URL(request.url).pathname,
    body: request.method === 'PUT' ? request.clone().json() : Promise.resolve(null),
  });
};
afterEach(() => {
  mockServer.events.removeListener('request:start', record);
  requests.length = 0;
});

async function open(email: string) {
  await startBoSession(issueMockBoSession(email, 'A'));
  mockServer.events.on('request:start', record);
  renderApp(`/backoffice/outlets/${I.outlet.A_SNP}/settings`);
  const region = await screen.findByRole('region', { name: 'Pajak & service charge' });
  await within(region).findByLabelText('Tarif PB1');
  return { user: userEvent.setup(), region };
}

/** Nilai baris contoh nota berlabel `label` (awal teks). */
function receipt(label: string) {
  const aside = screen.getByRole('complementary', { name: 'Contoh nota' });
  const dt = within(aside)
    .getAllByRole('term')
    .find((d) => d.textContent.startsWith(label));
  return dt?.nextElementSibling?.textContent;
}

async function retype(user: ReturnType<typeof userEvent.setup>, label: string, text: string) {
  const input = screen.getByLabelText(label);
  await user.clear(input);
  await user.type(input, text);
}

describe('contoh nota lokal [CORE_POS-005 AC4]', () => {
  it('glob `./*.section.tsx` memuat bagian pajak', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.title])).toContainEqual([
      'pajak',
      'Pajak & service charge',
    ]);
  });

  it('fungsi contoh nota = domain pajak bersama (exclude, include, pembulatan)', () => {
    const d = { ...DEFAULT_OUTLET_TAX_SETTINGS };
    expect(previewReceipt(d)).toMatchObject({ dpp: 100_000n, tax: 10_000n, total: 110_000n });
    expect(
      previewReceipt({ ...d, scBp: 500, cashRoundingMode: 'down', cashRoundingUnit: 1000 }),
    ).toEqual({
      menu: 100_000n,
      dpp: 105_000n,
      serviceCharge: 5_000n,
      tax: 10_500n,
      total: 115_500n,
      rounding: -500n,
      payable: 115_000n,
    });
    expect(previewReceipt({ ...d, priceIncludesTax: true })).toMatchObject({
      dpp: 90_909n,
      tax: 9_091n,
      total: 100_000n,
    });
  });

  it('ubah tarif/opsi → contoh nota berubah tanpa request', async () => {
    const { user } = await open('rina@kota.id');
    expect(receipt('DPP')).toBe('Rp100.000');
    expect(receipt('Total')).toBe('Rp110.000');
    const loaded = requests.length;

    await retype(user, 'Service charge', '5');
    expect(receipt('Service charge 5%')).toBe('Rp5.000');
    expect(receipt('PB1 10%')).toBe('Rp10.500');
    expect(receipt('Total')).toBe('Rp115.500');

    await user.click(screen.getByRole('radio', { name: 'Ke bawah' }));
    await user.click(screen.getByRole('radio', { name: 'Rp1.000' }));
    expect(receipt('Pembulatan tunai')).toBe('−Rp500');
    expect(receipt('Dibayar tunai')).toBe('Rp115.000');

    await retype(user, 'Tarif PB1', '5,5');
    expect(receipt('PB1 5,5%')).toBe('Rp5.775');

    await user.click(screen.getByRole('radio', { name: 'Sudah termasuk PB1' }));
    expect(receipt('PB1 5,5% (termasuk harga)')).toBeTruthy();
    expect(requests).toHaveLength(loaded);
  });

  it('persen > 2 desimal / di luar rentang → pesan, Simpan nonaktif, contoh memakai tarif valid terakhir', async () => {
    const { user } = await open('rina@kota.id');
    await retype(user, 'Tarif PB1', '5,555');
    expect(screen.getByLabelText('Tarif PB1').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/Isi 0–10, maksimal 2 desimal/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Simpan' }).disabled).toBe(true);
    expect(receipt('PB1 5,55%')).toBe('Rp5.550');
    await retype(user, 'Tarif PB1', '11');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Simpan' }).disabled).toBe(true);
  });
});

describe('simpan setelan pajak [CORE_POS-005 AC4]', () => {
  it('Owner simpan → PUT seluruh setelan + version; "Berlaku untuk order baru mulai sekarang"', async () => {
    const { user } = await open('rina@kota.id');
    expect(screen.getByText(/di bawah ambang PBJT daerah memakai PB1 0%/)).toBeTruthy();
    await retype(user, 'Service charge', '5,5');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(await screen.findByText(/Berlaku untuk order baru mulai sekarang/)).toBeTruthy();
    expect(screen.getByText(/versi 2/)).toBeTruthy();
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.path).toBe(`/api/outlets/${I.outlet.A_SNP}/tax-settings`);
    expect(await put?.body).toEqual({
      settings: { ...DEFAULT_OUTLET_TAX_SETTINGS, scBp: 550 },
      version: 1,
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Simpan' }).disabled).toBe(true);
  });

  it('409 VERSION_CONFLICT → "Setelan diubah orang lain, muat ulang"; Muat ulang → isi server terbaru', async () => {
    const { user } = await open('rina@kota.id');
    bumpMockTaxSettings(I.outlet.A_SNP);
    await retype(user, 'Tarif PB1', '5');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Setelan diubah orang lain, muat ulang.',
    );
    await user.click(screen.getByRole('button', { name: 'Muat ulang' }));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Service charge').value).toBe('7');
    });
    expect(screen.getByLabelText<HTMLInputElement>('Tarif PB1').value).toBe('10');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Manager (canEdit false) → hanya-baca: isian nonaktif, tanpa tombol Simpan', async () => {
    const { region } = await open('mila@kota.id');
    expect(within(region).getByRole('note').textContent).toMatch(/Hanya-baca/);
    // Dinonaktifkan lewat <fieldset disabled> (properti `.disabled` elemen tidak ikut berubah).
    expect(within(region).getByLabelText('Tarif PB1').matches(':disabled')).toBe(true);
    for (const r of within(region).getAllByRole('radio')) expect(r.matches(':disabled')).toBe(true);
    expect(within(region).queryByRole('button', { name: 'Simpan' })).toBeNull();
    expect(receipt('Total')).toBe('Rp110.000');
  });
});
