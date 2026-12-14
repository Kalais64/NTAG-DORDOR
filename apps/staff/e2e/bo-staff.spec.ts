import { expect, test, type Locator, type Page } from '@playwright/test';

// CORE_IAM-007 AC5 (MSW): daftar staf + lencana PIN, tambah/ubah dengan peran dibatasi pangkat, PIN tersamar +
// konfirmasi, konfirmasi nonaktifkan, dialog bisa dipakai keyboard, dan target ketuk ≥44 px di tablet & HP.
async function openStaff(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  // Navigasi di dalam aplikasi: muat ulang halaman ikut me-reset server tiruan MSW.
  await page.getByRole('link', { name: 'Staf', exact: true }).click();
  await expect(page).toHaveURL(/\/backoffice\/staff$/);
  await expect(row(page, 'Sari')).toBeVisible();
}
const row = (page: Page, name: string) => page.getByRole('listitem', { name, exact: true });

async function expectTapTargets(scope: Locator) {
  const targets = scope.locator('button, input:not([type=checkbox]), select, label:has(input)');
  expect(await targets.count()).toBeGreaterThan(0);
  for (const el of await targets.all()) {
    const box = await el.boundingBox();
    expect(box?.height, await el.innerText()).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
}
/** Tanpa gulir mendatar (HP): semua isi muat di lebar layar. */
const overflowX = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('Owner: lencana PIN, tambah kasir ber-PIN, reset PIN, nonaktifkan dengan konfirmasi', async ({
  page,
}) => {
  await openStaff(page, 'rina@kota.id');
  await expect(row(page, 'Budi')).toContainText('PIN normal');
  await expect(row(page, 'Bima')).toContainText('Terkunci');
  await expect(row(page, 'Joko')).toContainText('Diblokir');
  await expect(row(page, 'Sari')).toContainText('Wajib reset');
  await expectTapTargets(page.getByRole('main'));
  expect(await overflowX(page)).toBe(0);

  await page.getByRole('button', { name: 'Tambah staf' }).click();
  const form = page.getByRole('dialog', { name: 'Tambah staf' });
  await expect(form).toBeFocused();
  await expectTapTargets(form);
  await form.getByLabel('Nama tampilan').fill('Tono');
  for (const label of ['PIN (6 angka)', 'Ulangi PIN']) {
    await expect(form.getByLabel(label)).toHaveAttribute('type', 'password');
    await form.getByLabel(label).fill('123456');
  }
  await form.getByRole('button', { name: 'Simpan' }).click();
  await expect(form).toContainText('PIN terlalu mudah ditebak');
  for (const label of ['PIN (6 angka)', 'Ulangi PIN']) await form.getByLabel(label).fill('482915');
  await form.getByRole('button', { name: 'Simpan' }).click();
  await expect(form).toHaveCount(0);
  await expect(row(page, 'Tono')).toContainText('Kasir · Senopati · PIN normal');

  await page.getByRole('button', { name: 'Reset PIN Sari' }).click();
  const pin = page.getByRole('dialog', { name: 'PIN Sari' });
  for (const label of ['PIN (6 angka)', 'Ulangi PIN']) await pin.getByLabel(label).fill('739164');
  await pin.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(row(page, 'Sari')).toContainText('PIN normal');

  await page.getByRole('button', { name: 'Nonaktifkan Sari' }).click();
  const confirm = page.getByRole('dialog', { name: 'Nonaktifkan Sari?' });
  await expectTapTargets(confirm);
  await confirm.getByRole('button', { name: 'Nonaktifkan' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(row(page, 'Sari')).toContainText('Nonaktif');
  await expect(page.getByRole('button', { name: 'Aktifkan Sari' })).toBeVisible();
});

test('Manager: peran dan outlet terbatas; staf di luar wewenang tanpa tombol', async ({ page }) => {
  await openStaff(page, 'mila@kota.id');
  await expect(row(page, 'Joko')).toHaveCount(0);
  await expect(row(page, 'Budi').getByRole('button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tambah staf' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByRole('option')).toHaveText(['Kasir', 'Barista', 'Pelayan']);
  await expect(form.getByRole('checkbox')).toHaveCount(1);
  await expect(form.getByLabel('Senopati · SNP')).toBeChecked();
});

test('dialog: latar tidak bisa difokus, Esc menutup, fokus kembali ke tombol pemicu', async ({
  page,
}) => {
  await openStaff(page, 'rina@kota.id');
  const opener = page.getByRole('button', { name: 'Ubah Budi' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Ubah Budi' })).toBeFocused();
  await expect(page.locator('#app')).toHaveAttribute('inert', '');
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('#app'))).toBe(false);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
});
