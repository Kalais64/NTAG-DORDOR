import { expect, test } from '@playwright/test';

import type { MockControl } from '../mocks/browser';
import { loginPin, pairMockDevice } from './helpers';

// CORE_IAM-003 AC5 (dengan MSW): Sari dinonaktifkan saat keranjang berisi → request berikutnya 401 → kembali ke
// /pos/login, nama Sari hilang, keranjang utuh; Rina (Owner) melanjutkan keranjang yang sama.
test('staf dinonaktifkan: kembali ke login, keranjang utuh', async ({ page }) => {
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();

  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }).click();
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp80.500');
  await page.getByRole('button', { name: '100.000', exact: true }).click();

  await page.evaluate(() => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.disableUser('Sari');
  });
  await page.getByRole('button', { name: /^Bayar/ }).click();

  await expect(page).toHaveURL(/\/pos\/login$/);
  const notice = page.getByText(/akses staf dicabut/);
  await expect(notice).toBeVisible();
  await expect(page.getByRole('button', { name: /Rina/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sari/ })).toHaveCount(0);
  // Pesan tidak terpotong: tinggi kotak menampung seluruh teks.
  expect(await notice.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);

  await loginPin(page, 'Rina', '900001');
  await expect(page).not.toHaveURL(/\/pos\/login$/);
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp80.500');
  await expect(page.getByRole('button', { name: /^Bayar/ })).toBeEnabled();
});
