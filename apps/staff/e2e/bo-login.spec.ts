import { BACKOFFICE_LOGIN_FAILED_MESSAGE } from '@seduhin/contracts';
import { expect, test, type Page } from '@playwright/test';

// CORE_IAM-005 AC5 (MSW): email + sandi → shell backoffice (nama brand, pemilih outlet, Keluar, "Dasbor hari ini");
// 401 = satu pesan seragam; >1 brand → daftar pilih; refresh ditolak (401) → kembali ke login.
async function login(page: Page, email: string, password = 'kopi-pagi') {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill(password);
  await page.getByRole('button', { name: 'Masuk' }).click();
}

test('login 1 brand → shell backoffice; Keluar → login', async ({ page }) => {
  await login(page, 'rina@kota.id', 'salah-sandi');
  await expect(page.getByRole('alert')).toHaveText(BACKOFFICE_LOGIN_FAILED_MESSAGE);
  await login(page, 'tidakada@kota.id');
  await expect(page.getByRole('alert')).toHaveText(BACKOFFICE_LOGIN_FAILED_MESSAGE);

  await login(page, 'rina@kota.id');
  await expect(page).toHaveURL(/\/backoffice$/);
  await expect(page.getByRole('heading', { name: 'KOTA Coffee' })).toBeVisible();
  await expect(page.getByText('DASBOR HARI INI')).toBeVisible();
  await page.getByRole('combobox', { name: 'Outlet' }).selectOption({ label: 'Kemang · KMG' });
  await expect(page.getByText('Belum ada data hari ini untuk Kemang.')).toBeVisible();

  const logout = page.waitForRequest((r) => r.url().endsWith('/api/auth/logout'));
  await page.getByRole('button', { name: 'Keluar' }).click();
  await expect(page).toHaveURL(/\/backoffice\/login$/);
  expect((await logout).headers().authorization).toBeUndefined();
});

test('>1 brand → pilih brand; refresh ditolak saat muat ulang → login', async ({ page }) => {
  await login(page, 'andi@kota.id');
  await page.getByRole('button', { name: /KOTA Makassar/ }).click();
  await expect(page.getByRole('heading', { name: 'KOTA Makassar' })).toBeVisible();

  // Server tiruan di halaman ikut ter-reset saat muat ulang → refresh token tidak dikenal → 401.
  const refresh = page.waitForResponse((r) => r.url().endsWith('/api/auth/refresh'));
  await page.reload();
  expect((await refresh).status()).toBe(401);
  await expect(page).toHaveURL(/\/backoffice\/login$/);
});
