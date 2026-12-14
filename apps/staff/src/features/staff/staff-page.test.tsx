// @vitest-environment jsdom
import { PERMISSION } from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { issueMockBoSession, revokeMockPermission, setMockRole } from '../../../mocks/backoffice';
import { fail } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';

async function openStaff(email: string) {
  await startBoSession(issueMockBoSession(email, 'A'));
  renderApp('/backoffice/staff');
  await screen.findByRole('listitem', { name: 'Sari' });
  return userEvent.setup();
}
const row = (name: string) => screen.getByRole('listitem', { name });
const btn = (name: string) => screen.queryByRole('button', { name });

describe('daftar staf backoffice [CORE_IAM-007 AC5]', () => {
  it('Owner: nama, peran, outlet, dan lencana PIN normal/terkunci/diblokir/wajib reset', async () => {
    await openStaff('rina@kota.id');
    const text = (name: string) => row(name).textContent;
    expect(text('Rina')).toMatch(/Rina \(Anda\)Owner · Semua outlet · PIN normal/);
    expect(text('Sari')).toMatch(/Kasir · Senopati.*Wajib reset/);
    expect(text('Bima')).toMatch(/Barista · Senopati.*Terkunci/);
    expect(text('Joko')).toMatch(/Kasir · Kemang.*Diblokir/);
    expect(text('Budi')).toContain('Kasir · Senopati, Kemang · PIN normal');
    expect(screen.queryByRole('listitem', { name: 'Dewi' })).toBeNull();
    // Status sendiri tidak bisa diubah (403 `SELF_CHANGE_FORBIDDEN`): tanpa tombol.
    expect(btn('Nonaktifkan Rina')).toBeNull();
    expect(btn('Nonaktifkan Budi')).toBeTruthy();
  });

  it('Manager SNP: staf outlet lain tidak tampil; Rina dan Budi (SNP + KMG) hanya dilihat', async () => {
    await openStaff('mila@kota.id');
    expect(screen.queryByRole('listitem', { name: 'Joko' })).toBeNull();
    expect(row('Budi').textContent).toContain('Senopati, 1 outlet lain');
    for (const name of ['Budi', 'Rina']) expect(within(row(name)).queryByRole('button')).toBeNull();
    expect(btn('Nonaktifkan Sari')).toBeTruthy();
  });

  it('nonaktifkan: konfirmasi dulu, satu permintaan walau diklik dua kali, lalu bisa diaktifkan lagi', async () => {
    const user = await openStaff('rina@kota.id');
    const patches: unknown[] = [];
    mockServer.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH') patches.push(request.url);
    });
    const opener = screen.getByRole('button', { name: 'Nonaktifkan Sari' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Nonaktifkan Sari?' });
    expect(document.activeElement).toBe(dialog);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(patches).toHaveLength(0);

    await user.click(opener);
    await user.dblClick(screen.getByRole('button', { name: 'Nonaktifkan' }));
    await user.click(await screen.findByRole('button', { name: 'Aktifkan Sari' }));
    expect(row('Sari').textContent).toContain('Nonaktif');
    expect(patches).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Aktifkan' }));
    expect(await screen.findByRole('button', { name: 'Nonaktifkan Sari' })).toBeTruthy();
    mockServer.events.removeAllListeners();
  });

  it('LAST_OWNER → pesan di dialog, dialog tetap terbuka', async () => {
    mockServer.use(http.patch('/api/iam/staff/:id', () => fail('LAST_OWNER')));
    const user = await openStaff('rina@kota.id');
    await user.click(screen.getByRole('button', { name: 'Nonaktifkan Budi' }));
    await user.click(screen.getByRole('button', { name: 'Nonaktifkan' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/minimal satu Owner aktif/);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('jaringan putus saat menyimpan → galat langsung, bukan ditahan; daftar lama tetap tampil', async () => {
    const user = await openStaff('rina@kota.id');
    mockServer.use(http.all('/api/*', () => HttpResponse.error()));
    await user.click(screen.getByRole('button', { name: 'Nonaktifkan Budi' }));
    await user.click(screen.getByRole('button', { name: 'Nonaktifkan' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Server tidak menjawab/);
    await waitFor(() => {
      expect(btn('Batal')?.hasAttribute('disabled')).toBe(false);
    });
    await user.click(screen.getByRole('button', { name: 'Batal' }));
    expect(row('Budi')).toBeTruthy();
  });

  it('aktor tanpa peran yang boleh diberikan (pangkat terendah) → tombol "Tambah staf" tidak tampil', async () => {
    setMockRole('mila@kota.id', I.outlet.A_SNP, 'kasir');
    await openStaff('mila@kota.id');
    expect(btn('Tambah staf')).toBeNull();
  });

  it('Manager: tombol "Tambah staf" tampil', async () => {
    await openStaff('mila@kota.id');
    expect(btn('Tambah staf')).toBeTruthy();
  });

  it('akun tanpa `iam.staff.manage` → pesan izin, tanpa daftar, tanpa tautan Staf di dasbor', async () => {
    revokeMockPermission(PERMISSION.iamStaffManage, 'mila@kota.id', I.outlet.A_SNP);
    await startBoSession(issueMockBoSession('mila@kota.id', 'A'));
    const router = renderApp('/backoffice/staff');
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak punya izin mengelola/);
    expect(screen.queryByRole('list')).toBeNull();
    await userEvent.setup().click(screen.getByRole('link', { name: 'Dasbor' }));
    expect(await screen.findByRole('link', { name: 'Setelan outlet' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/backoffice');
    expect(screen.queryByRole('link', { name: 'Staf' })).toBeNull();
  });
});
