// @vitest-environment jsdom
import { IDEMPOTENCY_KEY_HEADER, PosCatalogResponseSchema, ShiftSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { describe, expect, it } from 'vitest';

import { mockServer } from '../../../mocks/node';
import { MOCK_LATTE_IDS as M, mockOrderCount, setMockOptionArchived } from '../../../mocks/pos';
import { loginAs, renderApp } from '../../../test/harness';
import { api, bearerAuth } from '../../lib/api';
import { uuidv7 } from '../../lib/uuidv7';
import { addVariant } from './cart';
import { cartStore } from './cart-store';

describe('opsi modifier diarsipkan, 422 MODIFIER_SELECTION_INVALID di layar kasir [CORE_POS-007]', () => {
  it('pesan galat, katalog dimuat ulang, kunci ditolak; keranjang diubah → kirim dengan Idempotency-Key baru', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const catalog = await api('/pos/catalog', {
      auth: bearerAuth(),
      schema: PosCatalogResponseSchema,
    });
    const latte = catalog.products.find((p) => p.id === M.product);
    const large = latte?.variants.find((v) => v.id === M.large);
    if (!latte || !large) throw new Error('produk tiruan tidak ada');
    // Keranjang tersimpan berisi Latte Large + Oat Milk (dipilih sebelum opsi diarsipkan).
    cartStore.update((c) => addVariant(c, latte, large, [{ optionId: M.oatMilk, qty: 1 }]));
    await cartStore.flush();

    const keys: (string | null)[] = [];
    let catalogGets = 0;
    mockServer.use(
      http.get('/api/pos/catalog', () => {
        catalogGets += 1;
      }),
      http.post('/api/pos/orders', ({ request }) => {
        keys.push(request.headers.get(IDEMPOTENCY_KEY_HEADER));
      }),
    );
    const user = userEvent.setup();
    renderApp('/pos');
    await screen.findByRole('button', { name: 'Kurangi Large' });
    await user.type(screen.getByLabelText('Uang tunai'), '100000');
    const before = catalogGets;

    // Oat Milk diarsipkan tanpa SSE: keranjang masih memuatnya sampai server menolak.
    setMockOptionArchived(E1_IDS.outlet.A_SNP, M.oatMilk, false);
    await user.click(screen.getByRole('button', { name: 'Bayar Rp53.000' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Pilihan modifier tidak valid atau opsi sudah tidak tersedia. Ubah item lalu coba lagi.',
    );
    await waitFor(() => {
      expect(catalogGets).toBeGreaterThan(before);
    });
    expect(cartStore.get().pending?.state).toBe('rejected');
    expect(mockOrderCount()).toBe(0);

    // Kasir mengubah keranjang: hapus Latte, tambah Aren Palm Latte Large → kunci baru, order tercipta.
    await user.click(screen.getByRole('button', { name: 'Kurangi Large' }));
    await user.click(screen.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
    await user.click(await screen.findByRole('button', { name: 'Bayar Rp43.500' }));
    expect((await screen.findByRole('dialog')).textContent).toContain('SNP-K1-0001');
    expect(mockOrderCount()).toBe(1);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});
