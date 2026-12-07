// @vitest-environment jsdom
import { ShiftSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { disableMockUser } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { loginAs, renderApp } from '../../../test/harness';
import { api, bearerAuth } from '../../lib/api';
import { session } from '../../lib/session';
import { uuidv7 } from '../../lib/uuidv7';
import { cartStore } from '../order/cart-store';

describe('staf dinonaktifkan saat sesi PIN aktif [CORE_IAM-003 AC5]', () => {
  it('401 → kembali ke /pos/login, nama hilang, keranjang utuh, tanpa kirim ulang; staf lain melanjutkan', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    await api('/shifts/open', {
      method: 'POST',
      auth: bearerAuth(),
      body: { id: uuidv7() },
      schema: ShiftSchema,
    });
    const user = userEvent.setup();
    const router = renderApp('/pos');
    await user.click(await screen.findByRole('button', { name: /Tambah Aren Palm Latte Medium/ }));
    await user.click(screen.getByRole('button', { name: '100.000' }));

    const bearerCalls: string[] = [];
    mockServer.events.on('request:start', ({ request }) => {
      if (request.headers.get('Authorization')?.startsWith('Bearer'))
        bearerCalls.push(new URL(request.url).pathname);
    });
    disableMockUser('Sari');
    await user.click(screen.getByRole('button', { name: /^Bayar/ }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pos/login');
    });
    expect(session.get()).toBeNull();
    expect(await screen.findByText(/akses staf dicabut/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Rina/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sari/ })).toBeNull();
    // Satu request ditolak, tidak ada percobaan ulang otomatis.
    await new Promise((r) => setTimeout(r, 50));
    expect(bearerCalls).toEqual(['/api/pos/orders']);

    const cart = await cartStore.load();
    expect(cart.lines).toHaveLength(1);
    expect(cart.tendered).toBe(100000n);
    mockServer.events.removeAllListeners();

    // Rina (Owner) melanjutkan keranjang yang sama di perangkat ini.
    await user.click(screen.getByRole('button', { name: /Rina/ }));
    for (const d of '900001') await user.click(screen.getByRole('button', { name: d }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pos');
    });
    expect((await screen.findByLabelText('Total')).textContent).toContain('Rp36.500');
  });

  it('kunci layar biasa tidak menampilkan pesan akses dicabut', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    session.clear();
    renderApp('/pos/login');
    expect(await screen.findByRole('button', { name: /Sari/ })).toBeTruthy();
    expect(screen.queryByText(/akses staf dicabut/)).toBeNull();
  });
});
