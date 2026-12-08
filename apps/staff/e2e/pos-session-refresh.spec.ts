import { expect, test, type Page } from '@playwright/test';

import type { MockControl } from '../mocks/browser';
import { loginPin, pairMockDevice } from './helpers';

// PLATFORM-005 AC5 (dengan MSW): access token habis → satu refresh diam-diam, aksi berhasil tanpa layar PIN;
// Kunci → POST /auth/logout lalu /pos/login; refresh ditolak → /pos/login dengan keranjang utuh.
const mock = (page: Page, fn: 'expireSessions' | 'expireRefresh') =>
  page.evaluate((f) => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock[f]();
  }, fn);

async function sariWithCart(page: Page) {
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }).click();
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp80.500');
}

test('token habis → refresh diam-diam, bayar berhasil; Kunci → logout', async ({ page }) => {
  await sariWithCart(page);
  const refreshes: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/auth/refresh')) refreshes.push(r.url());
  });

  await mock(page, 'expireSessions');
  await page.getByRole('button', { name: '100.000', exact: true }).click();
  await page.getByRole('button', { name: /^Bayar/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('SNP-K1-0001');
  await dialog.getByRole('button', { name: 'Order baru' }).click();
  await expect(page).not.toHaveURL(/\/pos\/login$/);
  expect(refreshes).toHaveLength(1);

  const logout = page.waitForRequest((r) => r.url().endsWith('/api/auth/logout'));
  await page.getByRole('button', { name: 'Kunci layar (Sari)' }).click();
  await expect(page).toHaveURL(/\/pos\/login$/);
  expect((await logout).method()).toBe('POST');
});

test('refresh ditolak → /pos/login, keranjang utuh', async ({ page }) => {
  await sariWithCart(page);
  await mock(page, 'expireSessions');
  await mock(page, 'expireRefresh');
  await page.getByRole('button', { name: '100.000', exact: true }).click();
  await page.getByRole('button', { name: /^Bayar/ }).click();

  await expect(page).toHaveURL(/\/pos\/login$/);
  await loginPin(page, 'Sari', '111111');
  await expect(page).not.toHaveURL(/\/pos\/login$/);
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp80.500');
});
