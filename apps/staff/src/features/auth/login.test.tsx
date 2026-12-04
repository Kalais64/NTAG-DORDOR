// @vitest-environment jsdom
import { E1_DEVICE_TOKENS } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { PIN_POLICY } from '../../../mocks/handlers';
import { renderApp } from '../../../test/harness';
import { saveDeviceToken } from '../../lib/device';
import { session } from '../../lib/session';

async function typePin(user: ReturnType<typeof userEvent.setup>, pin: string) {
  const pad = screen.getByRole('group', { name: 'Keypad PIN' });
  for (const d of pin) await user.click(within(pad).getByRole('button', { name: d }));
}

describe('login PIN [CORE_IAM-001 AC5]', () => {
  afterEach(() => {
    PIN_POLICY.maxAttempts = 5;
  });

  it('tanpa token perangkat → halaman pasang perangkat', async () => {
    const router = renderApp('/pos/login');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pos/dev-device');
    });
  });

  it('pilih nama, PIN salah menampilkan sisa percobaan, PIN benar login otomatis di digit ke-6', async () => {
    await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K1);
    const user = userEvent.setup();
    const router = renderApp('/pos/login');

    expect(await screen.findByRole('button', { name: /Bima/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Joko/ })).toBeNull();
    expect(screen.getByLabelText('Outlet').textContent).toBe('Senopati · SNP · WIB');
    await user.click(screen.getByRole('button', { name: /Sari/ }));

    await typePin(user, '111112');
    expect(await screen.findByText('PIN salah. Sisa percobaan: 4.')).toBeTruthy();
    expect(session.get()).toBeNull();

    await typePin(user, '111111');
    await waitFor(() => {
      expect(session.get()?.user.displayName).toBe('Sari');
    });
    expect(router.state.location.pathname).not.toBe('/pos/login');
  });

  it('outlet perangkat dari /pos/staff: tenant B tampil dengan zona WITA', async () => {
    await saveDeviceToken(E1_DEVICE_TOKENS.B_SNP_K1);
    renderApp('/pos/login');
    expect((await screen.findByLabelText('Outlet')).textContent).toBe('Pettarani · SNP · WITA');
    expect(screen.getByRole('button', { name: /Dewi/ })).toBeTruthy();
  });

  it('terkunci setelah batas percobaan, PIN benar pun ditolak', async () => {
    PIN_POLICY.maxAttempts = 3;
    await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K1);
    const user = userEvent.setup();
    renderApp('/pos/login');
    await user.click(await screen.findByRole('button', { name: /Sari/ }));

    await typePin(user, '000000');
    await screen.findByText('PIN salah. Sisa percobaan: 2.');
    await typePin(user, '000000');
    await screen.findByText('PIN salah. Sisa percobaan: 1.');
    await typePin(user, '000000');
    expect(
      await screen.findByText(/^PIN terkunci\. Coba lagi pukul \d{2}\.\d{2} WIB\.$/),
    ).toBeTruthy();
    await typePin(user, '111111');
    await screen.findByText(/^PIN terkunci/);
    expect(session.get()).toBeNull();
  });
});
