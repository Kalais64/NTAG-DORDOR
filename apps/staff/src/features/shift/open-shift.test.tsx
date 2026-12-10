// @vitest-environment jsdom
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { mockServer } from '../../../mocks/node';
import { loginAs, renderApp } from '../../../test/harness';

/** Rekam body POST /shifts/open lalu teruskan ke handler mock (resolver tanpa return = lanjut). */
function recordOpenRequests() {
  const bodies: { id: string; openingFloat?: number }[] = [];
  mockServer.use(
    http.post('/api/shifts/open', async ({ request }) => {
      bodies.push((await request.clone().json()) as (typeof bodies)[number]);
    }),
  );
  return bodies;
}

const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
};

describe('buka shift [CORE_SHIFT-001 AC5]', () => {
  afterEach(() => {
    setOnline(true);
  });

  it('kasir tanpa shift diarahkan ke buka shift; kas awal terisi dari setelan; ketuk ganda = satu ID', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    const bodies = recordOpenRequests();
    const user = userEvent.setup();
    const router = renderApp('/pos');

    expect((await screen.findByLabelText('Kas awal')).textContent).toBe('Rp200.000');
    expect(router.state.location.pathname).toBe('/pos/shift/open');
    await user.dblClick(screen.getByRole('button', { name: 'Buka Shift' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pos');
    });
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
    expect(bodies[0]?.openingFloat).toBeUndefined();
  });

  it('ID_UNAVAILABLE → pesan singkat, ketukan berikutnya memakai UUIDv7 baru lalu berhasil', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    mockServer.use(
      http.post(
        '/api/shifts/open',
        () => HttpResponse.json({ code: 'ID_UNAVAILABLE', message: 'x' }, { status: 409 }),
        { once: true },
      ),
    );
    const bodies = recordOpenRequests(); // didaftarkan terakhir → dijalankan pertama
    const user = userEvent.setup();
    const router = renderApp('/pos/shift/open');

    await user.click(await screen.findByRole('button', { name: 'Buka Shift' }));
    expect(
      await screen.findByText('Shift belum terbuka. Ketuk Buka Shift sekali lagi.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Buka Shift' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pos');
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.id).not.toBe(bodies[0]?.id);
    expect(bodies[1]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });

  it('kas awal bisa diubah lewat keypad', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    const bodies = recordOpenRequests();
    const user = userEvent.setup();
    renderApp('/pos/shift/open');

    const pad = await screen.findByRole('group', { name: 'Keypad nominal' });
    for (const k of ['1', '5', '0', '000'])
      await user.click(within(pad).getByRole('button', { name: k }));
    expect(screen.getByLabelText('Kas awal').textContent).toBe('Rp150.000');
    await user.click(screen.getByRole('button', { name: 'Buka Shift' }));
    await waitFor(() => {
      expect(bodies[0]?.openingFloat).toBe(150000);
    });
  });

  it('barista tanpa izin dan perangkat offline tidak bisa membuka shift', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Bima, '222222');
    renderApp('/pos/shift/open');
    expect(await screen.findByText('Akun ini tidak punya izin membuka shift.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Buka Shift' }).disabled).toBe(
      true,
    );

    setOnline(false);
    expect(await screen.findByText('Butuh koneksi untuk membuka shift.')).toBeTruthy();
  });

  it('CORE_POS-004: shift kini 409 OUTLET_NOT_READY → pesan hubungi pemilik, tanpa form buka shift', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    mockServer.use(
      http.get('/api/shifts/current', () =>
        HttpResponse.json({ code: 'OUTLET_NOT_READY', message: 'x' }, { status: 409 }),
      ),
    );
    renderApp('/pos');

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Outlet belum siap dipakai. Hubungi pemilik untuk menyelesaikan pengaturan outlet.',
    );
    expect(screen.queryByRole('button', { name: 'Buka Shift' })).toBeNull();
  });
});
