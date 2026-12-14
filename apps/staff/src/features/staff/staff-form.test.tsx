// @vitest-environment jsdom
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { issueMockBoSession } from '../../../mocks/backoffice';
import { mockServer } from '../../../mocks/node';
import { BUDI_ID, patchMockStaff } from '../../../mocks/staff';
import { renderApp } from '../../../test/harness';
import { startBoSession } from '../backoffice-auth/bo-session';

let router: ReturnType<typeof renderApp>;
let writes: { method: string; path: string; body: unknown }[] = [];
beforeEach(() => {
  writes = [];
  mockServer.events.on('request:start', async ({ request }) => {
    if (request.method === 'GET' || !request.url.includes('/iam/staff')) return;
    const w = { method: request.method, path: new URL(request.url).pathname, body: {} as unknown };
    writes.push(w);
    w.body = await request.clone().json();
  });
});
afterEach(() => {
  mockServer.events.removeAllListeners();
});

async function openDialog(email: string, button: string) {
  await startBoSession(issueMockBoSession(email, 'A'));
  router = renderApp('/backoffice/staff');
  await screen.findByRole('listitem', { name: 'Sari' });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: button }));
  return user;
}
const dialog = () => screen.getByRole('dialog');
const options = () => screen.getAllByRole('option').map((o) => o.textContent);
const boxes = () => screen.getAllByRole('checkbox').map((c) => c.closest('label')?.textContent);

describe('form staf [CORE_IAM-007 AC5]', () => {
  it('tambah staf: PIN tersamar, satu POST, staf baru muncul di daftar', async () => {
    const user = await openDialog('rina@kota.id', 'Tambah staf');
    expect(options()).toEqual(['Owner', 'Manager', 'Kasir', 'Barista', 'Pelayan']);
    expect(boxes()).toEqual(['Semua outlet', 'Senopati · SNP', 'Kemang · KMG']);
    await user.type(screen.getByLabelText('Nama tampilan'), ' Tono ');
    for (const label of ['PIN (6 angka)', 'Ulangi PIN']) {
      const pin = screen.getByLabelText<HTMLInputElement>(label);
      expect([pin.type, pin.inputMode]).toEqual(['password', 'numeric']);
      await user.type(pin, '48a2915');
      expect(pin.value).toBe('482915');
    }
    await user.dblClick(screen.getByRole('button', { name: 'Simpan' }));
    expect((await screen.findByRole('listitem', { name: 'Tono' })).textContent).toContain(
      'Kasir · Senopati · PIN normal',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toEqual([
      {
        method: 'POST',
        path: '/api/iam/staff',
        body: {
          displayName: 'Tono',
          roleCode: 'kasir',
          outlets: [I.outlet.A_SNP],
          pin: '482915',
        },
      },
    ]);
  });

  it('Manager: tanpa peran Owner/Manager dan tanpa "Semua outlet"; hanya outletnya', async () => {
    await openDialog('mila@kota.id', 'Tambah staf');
    expect(options()).toEqual(['Kasir', 'Barista', 'Pelayan']);
    expect(boxes()).toEqual(['Senopati · SNP']);
  });

  it('isian salah ditahan di klien: nama kosong, tanpa outlet, PIN lemah, konfirmasi beda', async () => {
    const user = await openDialog('rina@kota.id', 'Tambah staf');
    await user.click(screen.getByLabelText('Senopati · SNP'));
    await user.type(screen.getByLabelText('PIN (6 angka)'), '123456');
    await user.type(screen.getByLabelText('Ulangi PIN'), '123456');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(dialog().textContent).toContain('Isi nama 1–40 huruf.');
    expect(dialog().textContent).toContain('Pilih 1–20 outlet.');
    expect(dialog().textContent).toContain('PIN terlalu mudah ditebak');
    await user.clear(screen.getByLabelText('PIN (6 angka)'));
    await user.type(screen.getByLabelText('PIN (6 angka)'), '482915');
    expect(dialog().textContent).toContain('Konfirmasi PIN tidak sama.');
    expect(writes).toEqual([]);
  });

  it('NAME_TAKEN → pesan di dialog, isian tetap', async () => {
    const user = await openDialog('rina@kota.id', 'Tambah staf');
    await user.type(screen.getByLabelText('Nama tampilan'), 'sari');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/sudah dipakai staf aktif/);
    expect(screen.getByLabelText<HTMLInputElement>('Nama tampilan').value).toBe('sari');
  });

  it('ubah: hanya field yang berubah; urutan centang outlet berbeda bukan perubahan', async () => {
    const user = await openDialog('rina@kota.id', 'Ubah Budi');
    // Lepas lalu centang lagi: isi sama, urutan terbalik.
    await user.click(screen.getByLabelText('Senopati · SNP'));
    await user.click(screen.getByLabelText('Senopati · SNP'));
    await user.selectOptions(screen.getByLabelText('Peran'), 'Barista');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect((await screen.findByText(/Barista · .*Kemang/)).textContent).toContain('Senopati');
    expect(writes).toEqual([
      { method: 'PATCH', path: `/api/iam/staff/${BUDI_ID}`, body: { roleCode: 'barista' } },
    ]);
  });

  it('tanpa perubahan → dialog ditutup tanpa permintaan', async () => {
    const user = await openDialog('rina@kota.id', 'Ubah Budi');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toEqual([]);
  });

  it('staf tanpa penugasan: Owner bisa mengganti namanya saja', async () => {
    patchMockStaff(BUDI_ID, { outlets: [] });
    const user = await openDialog('rina@kota.id', 'Ubah Budi');
    await user.type(screen.getByLabelText('Nama tampilan'), ' S');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect((await screen.findByRole('listitem', { name: 'Budi S' })).textContent).toContain(
      'Tanpa outlet',
    );
    expect(writes.map((w) => w.body)).toEqual([{ displayName: 'Budi S' }]);
  });

  it('diri sendiri: hanya nama (tanpa peran/outlet) dan PIN; `/bo/me` diambil ulang', async () => {
    const user = await openDialog('mila@kota.id', 'Ubah Mila');
    expect(within(dialog()).queryByRole('combobox')).toBeNull();
    expect(within(dialog()).queryByRole('checkbox')).toBeNull();
    const me: string[] = [];
    mockServer.events.on('request:start', ({ request }) => {
      if (request.url.endsWith('/bo/me')) me.push(request.url);
    });
    await user.type(screen.getByLabelText('Nama tampilan'), ' K');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(await screen.findByRole('listitem', { name: 'Mila K' })).toBeTruthy();
    expect(writes.map((w) => w.body)).toEqual([{ displayName: 'Mila K' }]);
    expect(me).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Reset PIN Mila K' })).toBeTruthy();
  });

  it('reset PIN: wajib diisi, PUT, lencana kembali normal, PIN tidak tertinggal di cache', async () => {
    const user = await openDialog('mila@kota.id', 'Reset PIN Sari');
    const save = screen.getByRole('button', { name: 'Simpan PIN' });
    await user.click(save);
    expect(dialog().textContent).toContain('Isi PIN 6 angka.');
    await user.type(screen.getByLabelText('PIN (6 angka)'), '482915');
    await user.type(screen.getByLabelText('Ulangi PIN'), '482915');
    await user.click(save);
    expect(await screen.findByText(/Kasir · Senopati · PIN normal/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toEqual([
      { method: 'PUT', path: `/api/iam/staff/${I.user.Sari}/pin`, body: { pin: '482915' } },
    ]);
    await waitFor(() => {
      expect(router.options.context.queryClient.getMutationCache().getAll()).toEqual([]);
    });
  });
});
