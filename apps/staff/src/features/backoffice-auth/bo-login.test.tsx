// @vitest-environment jsdom
import { BACKOFFICE_LOGIN_FAILED_MESSAGE, BackofficeLoginResponseSchema } from '@seduhin/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import {
  BO_PASSWORD,
  expireMockBoAccess,
  expireMockBoRefresh,
  revokeMockMembership,
} from '../../../mocks/backoffice';
import { renderApp } from '../../../test/harness';
import { api } from '../../lib/api';
import { boDb } from './bo-session';

async function login(email: string, password = BO_PASSWORD) {
  const user = userEvent.setup();
  const router = renderApp('/backoffice/login');
  await user.type(await screen.findByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Kata sandi'), password);
  await user.click(screen.getByRole('button', { name: 'Masuk' }));
  return { user, router };
}

const alertText = async (text: string) => (await screen.findByText(text)).textContent;

describe('login backoffice [CORE_IAM-005 AC5]', () => {
  it('1 brand → langsung masuk shell: nama brand, pemilih outlet, dasbor kosong', async () => {
    const { router } = await login(' Rina@Kota.id ');
    expect(await screen.findByRole('heading', { name: 'KOTA Coffee' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
    expect(screen.getByText('DASBOR HARI INI')).toBeTruthy();
    const outlets = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Outlet' });
    expect([...outlets.options].map((o) => o.text)).toEqual(['Senopati · SNP', 'Kemang · KMG']);
    expect(screen.queryByRole('button', { name: /Kunci/ })).toBeNull();
    // Refresh token di IndexedDB (access token hanya di memori).
    expect((await boDb.refresh.get('self'))?.refreshToken.split('.')).toHaveLength(3);
  });

  it('>1 brand → daftar pilih, tiap baris menukar tiketnya sendiri', async () => {
    const { user } = await login('andi@kota.id');
    const list = await screen.findByRole('list', { name: 'Daftar brand' });
    expect(list.textContent).toContain('KOTA Coffee');
    await user.click(screen.getByRole('button', { name: /KOTA Makassar/ }));
    expect(await screen.findByRole('heading', { name: 'KOTA Makassar' })).toBeTruthy();
    const outlets = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Outlet' });
    expect([...outlets.options].map((o) => o.text)).toEqual(['Pettarani · SNP']);
  });

  it('401 LOGIN_FAILED: sandi salah dan email tak dikenal → pesan yang sama persis', async () => {
    const { user } = await login('rina@kota.id', 'salah-sandi');
    const wrongPassword = await alertText(BACKOFFICE_LOGIN_FAILED_MESSAGE);
    expect(screen.getByLabelText<HTMLInputElement>('Kata sandi').value).toBe('');

    await user.clear(screen.getByLabelText('Email'));
    await user.type(screen.getByLabelText('Email'), 'tidakada@kota.id');
    await user.type(screen.getByLabelText('Kata sandi'), BO_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Masuk' }));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Kata sandi').value).toBe('');
    });
    expect(screen.getByRole('alert').textContent).toBe(wrongPassword);
    expect(await boDb.refresh.get('self')).toBeUndefined();
  });

  it('403 NOT_A_MEMBER → pesan sendiri, daftar brand dibuang (tiket hangus)', async () => {
    const { user, router } = await login('andi@kota.id');
    await screen.findByRole('list', { name: 'Daftar brand' });
    revokeMockMembership('andi@kota.id', 'B');
    await user.click(screen.getByRole('button', { name: /KOTA Makassar/ }));
    expect(await screen.findByText(/bukan lagi anggota aktif brand itu/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Daftar brand' })).toBeNull();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice/login');
  });

  it('403 PASSWORD_CHANGE_REQUIRED → pesan sendiri, tanpa sesi', async () => {
    await login('baru@kota.id');
    expect(await screen.findByText(/wajib diganti sebelum masuk/)).toBeTruthy();
    expect(await boDb.refresh.get('self')).toBeUndefined();
  });

  it('access habis → refresh sekali lalu lanjut; refresh ditolak → kembali ke login', async () => {
    const { router } = await login('rina@kota.id');
    await screen.findByRole('heading', { name: 'KOTA Coffee' });
    const first = (await boDb.refresh.get('self'))?.refreshToken;

    expireMockBoAccess();
    await router.options.context.queryClient.invalidateQueries({ queryKey: ['bo', 'me'] });
    await waitFor(async () => {
      expect((await boDb.refresh.get('self'))?.refreshToken).not.toBe(first);
    });
    expect(screen.getByRole('heading', { name: 'KOTA Coffee' })).toBeTruthy();

    expireMockBoAccess();
    expireMockBoRefresh();
    await router.options.context.queryClient.invalidateQueries({ queryKey: ['bo', 'me'] });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/backoffice/login');
    });
    expect(await boDb.refresh.get('self')).toBeUndefined();
  });

  it('muat ulang (access tidak di memori) → refresh dari IndexedDB, tetap masuk', async () => {
    const res = await api('/auth/login', {
      method: 'POST',
      auth: { anonymous: true },
      body: { email: 'rina@kota.id', password: BO_PASSWORD },
      schema: BackofficeLoginResponseSchema,
    });
    if (res.next !== 'session') throw new Error('harus sesi langsung');
    await boDb.refresh.put({ id: 'self', ...res });
    const router = renderApp('/backoffice');
    expect(await screen.findByRole('heading', { name: 'KOTA Coffee' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
    expect((await boDb.refresh.get('self'))?.refreshToken).not.toBe(res.refreshToken);
  });

  it('Keluar → refresh token dibuang, kembali ke login', async () => {
    const { user, router } = await login('rina@kota.id');
    await user.click(await screen.findByRole('button', { name: 'Keluar' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/backoffice/login');
    });
    expect(await boDb.refresh.get('self')).toBeUndefined();
  });
});
