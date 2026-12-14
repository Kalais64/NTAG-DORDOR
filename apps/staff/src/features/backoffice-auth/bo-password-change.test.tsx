// @vitest-environment jsdom
import { BackofficeSessionSchema } from '@seduhin/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import {
  BO_PASSWORD,
  expireMockChangeTickets,
  issueMockBoSession,
  lockMockBoAccount,
} from '../../../mocks/backoffice';
import { renderApp } from '../../../test/harness';
import { api, ApiFailure } from '../../lib/api';
import { boDb } from './bo-session';

const VALID_NEW = 'kopi arabika senopati pagi';

async function loginWith(email: string, password = BO_PASSWORD) {
  const user = userEvent.setup();
  const router = renderApp('/backoffice/login');
  await user.type(await screen.findByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Kata sandi'), password);
  await user.click(screen.getByRole('button', { name: 'Masuk' }));
  return { user, router };
}

describe('ganti kata sandi backoffice [CORE_IAM-006]', () => {
  it('mode wajib (1 brand): 422 rantai tiket → sukses masuk shell, sandi lama ditolak', async () => {
    const { user, router } = await loginWith('baru@kota.id');
    expect(await screen.findByRole('heading', { name: 'Buat kata sandi baru' })).toBeTruthy();
    expect(await boDb.refresh.get('self')).toBeUndefined();

    // Lolos cek klien (mode wajib belum tahu nama brand) → 422 server `contains_identity` + tiket pengganti.
    const nextInput = screen.getByLabelText('Kata sandi baru');
    const confirmInput = screen.getByLabelText('Konfirmasi kata sandi baru');
    await user.type(nextInput, 'kotacoffee123456');
    await user.type(confirmInput, 'kotacoffee123456');
    await user.click(screen.getByRole('button', { name: 'Simpan dan lanjut masuk' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(
        /Jangan hanya memakai nama email, brand/i,
      );
    });

    // Kirim ulang memakai tiket pengganti dengan frasa sah → masuk shell backoffice.
    await user.clear(nextInput);
    await user.clear(confirmInput);
    await user.type(nextInput, VALID_NEW);
    await user.type(confirmInput, VALID_NEW);
    await user.click(screen.getByRole('button', { name: 'Simpan dan lanjut masuk' }));

    expect(await screen.findByRole('heading', { name: 'KOTA Coffee' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
    expect((await boDb.refresh.get('self'))?.refreshToken.split('.')).toHaveLength(3);
  });

  it('mode wajib (>1 brand): sukses lanjut ke pilih brand lalu masuk shell', async () => {
    const { user, router } = await loginWith('baru2@kota.id');
    expect(await screen.findByRole('heading', { name: 'Buat kata sandi baru' })).toBeTruthy();

    await user.type(screen.getByLabelText('Kata sandi baru'), VALID_NEW);
    await user.type(screen.getByLabelText('Konfirmasi kata sandi baru'), VALID_NEW);
    await user.click(screen.getByRole('button', { name: 'Simpan dan lanjut masuk' }));

    const list = await screen.findByRole('list', { name: 'Daftar brand' });
    expect(list.textContent).toContain('KOTA Makassar');
    await user.click(screen.getByRole('button', { name: /KOTA Makassar/ }));
    expect(await screen.findByRole('heading', { name: 'KOTA Makassar' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
  });

  it('mode wajib: tiket kedaluwarsa (401) → kembali ke login dengan pesan jelas', async () => {
    const { user, router } = await loginWith('baru@kota.id');
    await screen.findByRole('heading', { name: 'Buat kata sandi baru' });
    expireMockChangeTickets();

    await user.type(screen.getByLabelText('Kata sandi baru'), VALID_NEW);
    await user.type(screen.getByLabelText('Konfirmasi kata sandi baru'), VALID_NEW);
    await user.click(screen.getByRole('button', { name: 'Simpan dan lanjut masuk' }));

    expect(await screen.findByText(/Tiket ganti kata sandi sudah kedaluwarsa/i)).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice/login');
    expect(await boDb.refresh.get('self')).toBeUndefined();
  });

  it('mode sukarela: menu akun → sandi lama salah (401) & terkunci → sukses + sesi lain dicabut', async () => {
    // Simulasi perangkat lain yang sudah login untuk akun yang sama.
    const otherDevice = issueMockBoSession('rina@kota.id', 'A');
    const { user, router } = await loginWith('rina@kota.id');
    await screen.findByRole('heading', { name: 'KOTA Coffee' });
    const beforeRefresh = (await boDb.refresh.get('self'))?.refreshToken;

    await user.click(screen.getByRole('button', { name: 'Menu akun' }));
    await user.click(screen.getByRole('menuitem', { name: 'Ganti kata sandi' }));
    expect(await screen.findByRole('heading', { name: 'Ganti kata sandi' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice/account/password');

    // Kata sandi saat ini salah → 401 LOGIN_FAILED, sesi tetap hidup, kolom sandi saat ini dibersihkan.
    await user.type(screen.getByLabelText('Kata sandi saat ini'), 'salah-lama');
    await user.type(screen.getByLabelText('Kata sandi baru'), VALID_NEW);
    await user.type(screen.getByLabelText('Konfirmasi kata sandi baru'), VALID_NEW);
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));

    expect(await screen.findByText(/salah atau akun sedang dikunci sementara/i)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Kata sandi saat ini').value).toBe('');
    expect(router.state.location.pathname).toBe('/backoffice/account/password');

    // Ganti berhasil → beri tahu sesi lain dicabut + token refresh baru disimpan + token perangkat lain 401.
    await user.type(screen.getByLabelText('Kata sandi saat ini'), BO_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));

    expect(await screen.findByText(/Sesi aktif di perangkat lain telah dicabut/i)).toBeTruthy();
    await waitFor(async () => {
      expect((await boDb.refresh.get('self'))?.refreshToken).not.toBe(beforeRefresh);
    });

    const otherRefreshErr: unknown = await api('/auth/refresh', {
      method: 'POST',
      auth: { anonymous: true },
      body: { refreshToken: otherDevice.refreshToken },
      schema: BackofficeSessionSchema,
    }).catch((e: unknown) => e);
    expect(otherRefreshErr instanceof ApiFailure && otherRefreshErr.status).toBe(401);

    // Akun terkunci → 401 LOGIN_FAILED seragam.
    lockMockBoAccount('rina@kota.id');
    await user.type(screen.getByLabelText('Kata sandi saat ini'), VALID_NEW);
    await user.type(screen.getByLabelText('Kata sandi baru'), 'seduhan kopi toraja sore ini');
    await user.type(
      screen.getByLabelText('Konfirmasi kata sandi baru'),
      'seduhan kopi toraja sore ini',
    );
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));
    expect(await screen.findByText(/salah atau akun sedang dikunci sementara/i)).toBeTruthy();
  });
});
