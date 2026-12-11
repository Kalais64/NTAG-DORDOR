// @vitest-environment jsdom
import { PERMISSION } from '@seduhin/contracts';
import { E1_DEVICE_TOKENS, E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import {
  grantMockPermission,
  PIN_POLICY,
  setMockPinStatus,
  throttleMockDevice,
} from '../../../mocks/handlers';
import { loginAs, renderApp } from '../../../test/harness';
import { saveDeviceToken } from '../../lib/device';
import { session } from '../../lib/session';
import { staffQuery } from './use-outlet';

type User = ReturnType<typeof userEvent.setup>;

async function typePin(user: User, pin: string) {
  const pad = screen.getByRole('group', { name: 'Keypad PIN' });
  for (const d of pin) await user.click(within(pad).getByRole('button', { name: d }));
}

/** Buka /pos/login dan tunggu daftar staf dari API tiruan (lihat login.test.tsx). */
async function openLogin() {
  const row = await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K1);
  const router = renderApp('/pos/login');
  await router.options.context.queryClient.query({ ...staffQuery(row), staleTime: 'static' });
  return router;
}

const staffButton = (name: string) => screen.findByRole('button', { name: new RegExp(name) });
const BLOCKED = 'PIN diblokir, minta Manager/Owner membuka.';

describe('status PIN di /pos/login [CORE_IAM-002 AC6]', () => {
  afterEach(() => {
    Object.assign(PIN_POLICY, { maxAttempts: 5, maxConsecutive: 10 });
  });

  it('gembok di staf terkunci/diblokir; ketuk → pesan + keypad mati', async () => {
    setMockPinStatus('Sari', 'locked');
    setMockPinStatus('Bima', 'blocked');
    const user = userEvent.setup();
    await openLogin();

    const sari = await staffButton('Sari');
    const bima = await staffButton('Bima');
    expect(sari.querySelector('[data-icon="lock"]')).not.toBeNull();
    expect(bima.querySelector('[data-icon="lock"]')).not.toBeNull();
    expect((await staffButton('Rina')).querySelector('[data-icon="lock"]')).toBeNull();
    expect(within(bima).getByText('Diblokir')).toBeTruthy();

    await user.click(sari);
    expect(screen.getByText(/^Terkunci sampai \d{2}\.\d{2} WIB\.$/)).toBeTruthy();
    const pad = screen.getByRole('group', { name: 'Keypad PIN' });
    expect(within(pad).getByRole('button', { name: '1' }).hasAttribute('disabled')).toBe(true);

    await user.click(bima);
    expect(screen.getByText(BLOCKED)).toBeTruthy();
    expect(within(pad).getByRole('button', { name: '1' }).hasAttribute('disabled')).toBe(true);

    await user.click(await staffButton('Rina'));
    expect(within(pad).getByRole('button', { name: '1' }).hasAttribute('disabled')).toBe(false);
  });

  it('gagal beruntun mencapai batas → 423 diblokir, daftar staf diambil ulang (gembok tampil)', async () => {
    Object.assign(PIN_POLICY, { maxAttempts: 3, maxConsecutive: 3 });
    const user = userEvent.setup();
    await openLogin();
    const sari = await staffButton('Sari');
    await user.click(sari);

    await typePin(user, '000000');
    await screen.findByText('PIN salah. Sisa percobaan: 2.');
    await typePin(user, '000000');
    await screen.findByText('PIN salah. Sisa percobaan: 1.');
    await typePin(user, '000000');
    expect(await screen.findByText(BLOCKED)).toBeTruthy();
    await waitFor(() => {
      expect(within(sari).getByText('Diblokir')).toBeTruthy();
    });
    expect(session.get()).toBeNull();
  });

  it('perangkat ditunda → 429 dengan jam coba lagi (zona outlet)', async () => {
    throttleMockDevice('A_SNP_K1');
    const user = userEvent.setup();
    await openLogin();
    await user.click(await staffButton('Rina'));
    await typePin(user, '900001');
    expect(
      await screen.findByText(
        /^Terlalu banyak PIN salah di tablet ini, coba lagi pukul \d{2}\.\d{2} WIB\.$/,
      ),
    ).toBeTruthy();
    expect(session.get()).toBeNull();
  });
});

describe('menu Staf: buka kunci PIN [CORE_IAM-002 AC6]', () => {
  it('Owner membuka PIN Sari dengan alasan; diri sendiri tanpa tombol', async () => {
    setMockPinStatus('Sari', 'blocked');
    await loginAs('A_SNP_K1', I.user.Rina, '900001');
    const user = userEvent.setup();
    renderApp('/pos/staff');

    expect(await screen.findByRole('link', { name: 'Staf' })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Buka kunci PIN Sari' }));
    expect(screen.queryByRole('button', { name: 'Buka kunci PIN Rina' })).toBeNull();

    const submit = screen.getByRole('button', { name: 'Buka kunci' });
    await user.type(screen.getByLabelText('Alasan buka kunci PIN Sari'), 'ok');
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.type(screen.getByLabelText('Alasan buka kunci PIN Sari'), ' lupa PIN');
    await user.click(submit);

    expect(await screen.findByText('PIN Sari sudah dibuka.')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Buka kunci PIN Sari' })).toBeNull();
    });
    expect(screen.getAllByText('PIN normal')).toHaveLength(3);
  });

  it('peran setara (Kasir ber-izin membuka Barista) → 403 ROLE_HIERARCHY dengan pesan jelas', async () => {
    grantMockPermission('Sari', PERMISSION.iamPinUnlock);
    setMockPinStatus('Bima', 'locked');
    await loginAs('A_SNP_K1', I.user.Sari, '111111');
    const user = userEvent.setup();
    renderApp('/pos/staff');

    await user.click(await screen.findByRole('button', { name: 'Buka kunci PIN Bima' }));
    await user.type(screen.getByLabelText('Alasan buka kunci PIN Bima'), 'lupa PIN');
    await user.click(screen.getByRole('button', { name: 'Buka kunci' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Tidak bisa membuka PIN staf dengan peran setara atau lebih tinggi dari peran Anda.',
    );
    expect(screen.getByText(/^Terkunci sampai/)).toBeTruthy();
  });

  it('tanpa izin iam.pin.unlock: tidak ada menu Staf maupun tombol buka kunci', async () => {
    setMockPinStatus('Bima', 'blocked');
    await loginAs('A_SNP_K1', I.user.Sari, '111111');
    renderApp('/pos/staff');
    expect(await screen.findByText('Akun ini tidak punya izin membuka PIN staf.')).toBeTruthy();
    expect(await screen.findByText(BLOCKED)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Staf' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Buka kunci/ })).toBeNull();
  });
});
