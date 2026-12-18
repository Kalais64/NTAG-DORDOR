// @vitest-environment jsdom
import { ShiftSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getResponse, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mockServer } from '../../../mocks/node';
import {
  mockOrderCount,
  posHandlers,
  setMockTaxSettings,
  setMockVariantPrice,
} from '../../../mocks/pos';
import { loginAs, renderApp } from '../../../test/harness';
import { api, bearerAuth } from '../../lib/api';
import { uuidv7 } from '../../lib/uuidv7';

const amountOf = (region: HTMLElement, label: string) =>
  within(region).getByText(label).nextElementSibling?.textContent;

describe('layar kasir [CORE_POS-003 AC1-AC2]', () => {
  it('A·SNP: total, tunai Rp100.000, nota SNP-K1-0001 lalu keranjang kosong', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const user = userEvent.setup();
    renderApp('/pos');

    await user.click(await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ }));
    await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
    const total = screen.getByLabelText('Total');
    expect(amountOf(total, 'Subtotal')).toBe('Rp70.000');
    expect(amountOf(total, 'Service charge 5%')).toBe('Rp3.500');
    expect(amountOf(total, 'PB1 10%')).toBe('Rp7.350');
    expect(amountOf(total, 'Pembulatan')).toBe('−Rp350');
    expect(amountOf(total, 'Total')).toBe('Rp80.500');

    const pay = screen.getByRole<HTMLButtonElement>('button', { name: /^Bayar/ });
    await user.click(screen.getByRole('button', { name: '50.000' }));
    expect(pay.disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: '100.000' }));
    expect(screen.getByText('Kembalian').nextElementSibling?.textContent).toBe('Rp19.500');
    expect(pay.disabled).toBe(false);

    await user.click(pay);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('SNP-K1-0001')).toBeTruthy();
    expect(within(dialog).getByText('Rp19.500')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Order baru' }));
    expect(screen.getByText('Ketuk menu untuk menambah item.')).toBeTruthy();
  });

  describe('layar pendek + item baru terlihat (pra-pilot, review PR #5)', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      // jsdom tidak punya scrollIntoView; hapus stub agar test lain tidak terpengaruh.
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('tinggi ≤760px: Total satu baris (disclosure); item baru digulir + disorot', async () => {
      vi.stubGlobal(
        'matchMedia',
        (query: string) =>
          ({
            matches: query === '(max-height: 760px)',
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }) as unknown as MediaQueryList,
      );
      const scrolled: Element[] = [];
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
      await api('/shifts/open', {
        method: 'POST',
        auth: bearerAuth(),
        body: { id: uuidv7() },
        schema: ShiftSchema,
      });
      const user = userEvent.setup();
      renderApp('/pos');

      await user.click(
        await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ }),
      );
      await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
      const [first, second] = within(screen.getByRole('list', { name: 'Item' })).getAllByRole(
        'listitem',
      );
      if (!first || !second) throw new Error('baris keranjang tidak ada');
      expect(scrolled.at(-1)).toBe(second);
      expect(second.classList.contains('cart-line-flash')).toBe(true);
      await user.click(within(first).getByRole('button', { name: 'Tambah Medium' }));
      expect(scrolled.at(-1)).toBe(first);

      const total = screen.getByRole('group', { name: 'Total' });
      const toggle = within(total).getByRole('button', { name: /^Total/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(within(total).queryByText('Subtotal')).toBeNull();
      expect(toggle.textContent).toContain('Rp117.500');
      await user.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      expect(details && within(details).getByText('PB1 10%')).toBeTruthy();
    });
  });

  it('CORE_POS-004: katalog 409 OUTLET_NOT_READY → pesan hubungi pemilik, bukan galat koneksi', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    mockServer.use(
      http.get('/api/pos/catalog', () =>
        HttpResponse.json({ code: 'OUTLET_NOT_READY', message: 'x' }, { status: 409 }),
      ),
    );
    renderApp('/pos');

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Outlet belum siap dipakai. Hubungi pemilik untuk menyelesaikan pengaturan outlet.',
    );
    expect(screen.queryByText(/Periksa koneksi/)).toBeNull();
  });

  it('QA-SIT01-01: SSE TaxSettingsChanged dan CatalogChanged menyegarkan katalog & total di layar', async () => {
    await loginAs('A_KMG_K1', E1_IDS.user.Joko, '333333');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const user = userEvent.setup();
    renderApp('/pos');

    await user.click(await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ }));
    await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
    expect(screen.getByRole('button', { name: 'Bayar Rp77.000' })).toBeTruthy();

    setMockTaxSettings(E1_IDS.outlet.A_KMG, { scBp: 500 });
    await screen.findByRole('button', { name: 'Bayar Rp80.850' });
    const total = screen.getByLabelText('Total');
    expect(amountOf(total, 'Service charge 5%')).toBe('Rp3.500');
    expect(amountOf(total, 'PB1 10%')).toBe('Rp7.350');

    setMockVariantPrice(E1_IDS.outlet.A_KMG, E1_IDS.catalogA.medium, 40000);
    await screen.findByRole('button', { name: 'Bayar Rp90.090' });
    expect(
      screen.getByRole('button', { name: /Tambah Aren Palm Latte Medium Rp40\.000/ }),
    ).toBeTruthy();
  });

  describe('pembayaran belum pasti + setelan berubah (review PR #113)', () => {
    const KMG = E1_IDS.outlet.A_KMG;
    const failOnce = (createOrder: boolean) => {
      mockServer.use(
        http.post(
          '/api/pos/orders',
          async ({ request }) => {
            // createOrder: order tercipta di server tetapi jawabannya hilang (replay saat dikirim ulang).
            if (createOrder) await getResponse(posHandlers, request);
            return HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 });
          },
          { once: true },
        ),
      );
    };

    /** Joko (A·KMG): Medium + Large, Uang pas Rp77.000, Bayar → 500 (hasil belum pasti, keranjang terkunci). */
    async function uncertainPayment(createOrder: boolean) {
      await loginAs('A_KMG_K1', E1_IDS.user.Joko, '333333');
      await api('/shifts/open', {
        method: 'POST',
        auth: bearerAuth(),
        body: { id: uuidv7() },
        schema: ShiftSchema,
      });
      const user = userEvent.setup();
      renderApp('/pos');
      await user.click(
        await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ }),
      );
      await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
      await user.click(screen.getByRole('button', { name: 'Uang pas' }));
      failOnce(createOrder);
      await user.click(screen.getByRole('button', { name: 'Bayar Rp77.000' }));
      await screen.findByText(/Pembayaran belum pasti/);
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Kosongkan' }).disabled).toBe(
        true,
      );
      // SC 5% aktif → total pratinjau Rp80.850, melebihi uang pas yang terkirim.
      setMockTaxSettings(KMG, { scBp: 500 });
      await waitFor(() => {
        expect(amountOf(screen.getByLabelText('Total'), 'Total')).toBe('Rp80.850');
      });
      return user;
    }

    it('order sudah tercipta: Bayar tetap aktif, kirim ulang = replay, satu order, keranjang terbuka', async () => {
      const user = await uncertainPayment(true);
      expect(mockOrderCount()).toBe(1);
      const pay = screen.getByRole<HTMLButtonElement>('button', { name: 'Bayar' });
      expect(pay.disabled).toBe(false);
      expect(screen.queryByText('Kembalian')).toBeNull();

      await user.click(pay);
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('KMG-K1-0001')).toBeTruthy();
      expect(within(dialog).getByText('Rp0')).toBeTruthy();
      expect(mockOrderCount()).toBe(1);
      await user.click(within(dialog).getByRole('button', { name: 'Order baru' }));
      expect(screen.getByText('Ketuk menu untuk menambah item.')).toBeTruthy();
    });

    // CORE_POS-007 AC2: body membawa `expectedTotal` (Rp77.000) dan server memeriksanya sebelum uang tunai, jadi
    // kiriman ulang dengan body tersimpan ditolak 409 PRICE_CHANGED (dulu 422 INSUFFICIENT_TENDER).
    it('order belum tercipta: kirim ulang → 409 harga berubah, keranjang terbuka, Uang pas baru bisa dibayar', async () => {
      const user = await uncertainPayment(false);
      await user.click(screen.getByRole('button', { name: 'Bayar' }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Harga atau pajak baru saja diperbarui. Total terbaru Rp80.850. Periksa lalu ketuk Bayar lagi.',
      );
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Kosongkan' }).disabled).toBe(
        false,
      );
      const pay = screen.getByRole<HTMLButtonElement>('button', { name: 'Bayar Rp80.850' });
      expect(pay.disabled).toBe(true);
      await user.click(screen.getByRole('button', { name: 'Uang pas' }));
      expect(pay.disabled).toBe(false);
      expect(mockOrderCount()).toBe(0);
    });
  });
});
