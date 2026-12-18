// @vitest-environment jsdom
import { IDEMPOTENCY_KEY_HEADER, ShiftSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { describe, expect, it } from 'vitest';

import { mockServer } from '../../../mocks/node';
import { mockOrderCount, setMockVariantPrice } from '../../../mocks/pos';
import { loginAs, renderApp } from '../../../test/harness';
import { api, bearerAuth } from '../../lib/api';
import { uuidv7 } from '../../lib/uuidv7';

describe('harga basi 409 PRICE_CHANGED di layar kasir [CORE_POS-007 AC4]', () => {
  it('refetch katalog, pesan + total terbaru, kirim ulang dengan Idempotency-Key baru', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const sent: { key: string | null; expectedTotal: unknown }[] = [];
    mockServer.use(
      http.post('/api/pos/orders', async ({ request }) => {
        const body = (await request.clone().json()) as { expectedTotal?: unknown };
        sent.push({
          key: request.headers.get(IDEMPOTENCY_KEY_HEADER),
          expectedTotal: body.expectedTotal,
        });
      }),
    );
    const user = userEvent.setup();
    renderApp('/pos');
    await user.click(await screen.findByRole('button', { name: /Tambah Aren Palm Latte Large/ }));
    await user.type(screen.getByLabelText('Uang tunai'), '100000');

    // Large naik ke Rp40.000 tanpa SSE (harga klien basi): 40.000 + SC 2.000 + PB1 4.200 = 46.200 → Rp46.000.
    setMockVariantPrice(E1_IDS.outlet.A_SNP, E1_IDS.catalogA.large, 40000, false);
    await user.click(screen.getByRole('button', { name: 'Bayar Rp43.500' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Harga atau pajak baru saja diperbarui. Total terbaru Rp46.000. Periksa lalu ketuk Bayar lagi.',
    );
    expect(mockOrderCount()).toBe(0);

    // Katalog dimuat ulang otomatis: pratinjau & tombol Bayar mengikuti harga server.
    const pay = await screen.findByRole('button', { name: 'Bayar Rp46.000' });
    await user.click(pay);
    expect((await screen.findByRole('dialog')).textContent).toContain('SNP-K1-0001');
    expect(mockOrderCount()).toBe(1);
    await waitFor(() => {
      expect(sent.map((s) => s.expectedTotal)).toEqual([43500, 46000]);
    });
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });
});
