import { expect, test, type Page } from '@playwright/test';

// CORE_IAM-006 AC5 (MSW, Chromium + WebKit, tablet + HP):
// Mode wajib (petunjuk langsung, tampil/sembunyi, autocomplete="new-password", tempel, 422 rantai tiket, 401 tiket
// kedaluwarsa, sukses → shell) dan mode sukarela dari menu akun (401 LOGIN_FAILED, sukses → info sesi lain dicabut).
async function login(page: Page, email: string, password = 'kopi-pagi') {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill(password);
  await page.getByRole('button', { name: 'Masuk' }).click();
}

test('mode wajib: petunjuk langsung, tampil/sembunyi, 422 rantai tiket, lalu masuk shell', async ({
  page,
}) => {
  await login(page, 'baru@kota.id');
  await expect(page.getByRole('heading', { name: 'Buat kata sandi baru' })).toBeVisible();

  const nextInput = page.getByLabel('Kata sandi baru', { exact: true });
  const confirmInput = page.getByLabel('Konfirmasi kata sandi baru', { exact: true });
  await expect(nextInput).toHaveAttribute('autocomplete', 'new-password');
  await expect(nextInput).toHaveAttribute('type', 'password');

  // Tombol tampil/sembunyi
  await page.getByRole('button', { name: 'Tampilkan kata sandi baru' }).click();
  await expect(nextInput).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Sembunyikan kata sandi baru' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Petunjuk panjang & bukan sandi umum berubah saat mengetik
  await nextInput.fill('passwordpassword');
  await expect(page.getByTestId('password-length')).toContainText('16 / minimal 15 karakter');
  await expect(page.locator('[data-rule="too_short"]')).toHaveAttribute('data-state', 'ok');
  await expect(page.locator('[data-rule="common"]')).toHaveAttribute('data-state', 'fail');

  // Galat 422 dari server (nama brand) + rantai tiket pengganti
  await nextInput.fill('kotacoffee123456');
  await confirmInput.fill('kotacoffee123456');
  await page.getByRole('button', { name: 'Simpan dan lanjut masuk' }).click();
  await expect(page.getByRole('alert')).toContainText(/brand/i);

  // Tempel / isi frasa sah (spasi diizinkan) memakai tiket pengganti → masuk shell backoffice
  const validPhrase = 'kopi arabika senopati pagi';
  await nextInput.fill(validPhrase);
  await confirmInput.fill(validPhrase);
  await expect(page.locator('[data-rule="common"]')).toHaveAttribute('data-state', 'ok');
  await expect(page.locator('[data-rule="confirm"]')).toHaveAttribute('data-state', 'ok');
  await page.getByRole('button', { name: 'Simpan dan lanjut masuk' }).click();

  await expect(page).toHaveURL(/\/backoffice$/);
  await expect(page.getByRole('heading', { name: 'KOTA Coffee' })).toBeVisible();
});

test('mode wajib: tiket kedaluwarsa (401) → kembali ke login dengan pesan jelas', async ({
  page,
}) => {
  await login(page, 'kedaluwarsa@kota.id');
  await expect(page.getByRole('heading', { name: 'Buat kata sandi baru' })).toBeVisible();

  await page.getByLabel('Kata sandi baru', { exact: true }).fill('kopi arabika senopati pagi');
  await page
    .getByLabel('Konfirmasi kata sandi baru', { exact: true })
    .fill('kopi arabika senopati pagi');
  await page.getByRole('button', { name: 'Simpan dan lanjut masuk' }).click();

  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(/kedaluwarsa/i);
});

test('mode sukarela: menu akun → 401 sandi lama salah → sukses & info sesi lain dicabut', async ({
  page,
}) => {
  await login(page, 'rina@kota.id');
  await expect(page.getByRole('heading', { name: 'KOTA Coffee' })).toBeVisible();

  await page.getByRole('button', { name: 'Menu akun' }).click();
  await page.getByRole('menuitem', { name: 'Ganti kata sandi' }).click();
  await expect(page).toHaveURL(/\/backoffice\/account\/password$/);
  await expect(page.getByRole('heading', { name: 'Ganti kata sandi' })).toBeVisible();

  const curInput = page.getByLabel('Kata sandi saat ini', { exact: true });
  const nextInput = page.getByLabel('Kata sandi baru', { exact: true });
  const confirmInput = page.getByLabel('Konfirmasi kata sandi baru', { exact: true });

  await curInput.fill('salah-lama');
  await nextInput.fill('kopi arabika senopati pagi');
  await confirmInput.fill('kopi arabika senopati pagi');
  await page.getByRole('button', { name: 'Simpan kata sandi baru' }).click();
  await expect(page.getByRole('alert')).toContainText(/salah atau akun sedang dikunci sementara/i);
  await expect(page).toHaveURL(/\/backoffice\/account\/password$/);

  await curInput.fill('kopi-pagi');
  await page.getByRole('button', { name: 'Simpan kata sandi baru' }).click();
  await expect(page.getByText(/Sesi aktif di perangkat lain telah dicabut/i)).toBeVisible();

  await page.getByRole('link', { name: 'Kembali ke dasbor' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
  await expect(page.getByRole('heading', { name: 'KOTA Coffee' })).toBeVisible();
});
