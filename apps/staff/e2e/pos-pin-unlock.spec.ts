import { expect, test, type Page } from '@playwright/test';

import type { MockControl } from '../mocks/browser';
import { loginPin, typePin } from './helpers';

type Pins = [name: string, status: Parameters<MockControl['setPinStatus']>[1]][];

const setPins = (page: Page, pins: Pins) =>
  page.evaluate((list) => {
    const m = (window as unknown as { __seduhinMock: MockControl }).__seduhinMock;
    for (const [name, status] of list) m.setPinStatus(name, status);
  }, pins);

/**
 * Pasang A·SNP·K1 setelah status PIN tiruan diatur, agar daftar staf pertama sudah memuatnya (state MSW hidup di
 * halaman; muat ulang mengosongkannya).
 */
async function pairWith(page: Page, pins: Pins) {
  await page.goto('/pos/dev-device');
  await page.waitForFunction(() => '__seduhinMock' in window);
  await setPins(page, pins);
  await page.getByRole('button', { name: 'A · SNP · K1', exact: true }).click();
  await expect(page).toHaveURL(/\/pos\/login$/);
}

const lockIcon = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(name) }).locator('[data-icon="lock"]');

// CORE_IAM-002 AC6: gembok di daftar staf, pesan terkunci/diblokir, 429 perangkat ditunda.
test('login: staf terkunci/diblokir dan tablet ditunda', async ({ page }) => {
  await pairWith(page, [
    ['Sari', 'blocked'],
    ['Bima', 'locked'],
  ]);
  await expect(lockIcon(page, 'Sari')).toBeVisible();
  await expect(lockIcon(page, 'Bima')).toBeVisible();
  await expect(lockIcon(page, 'Rina')).toHaveCount(0);

  await page.getByRole('button', { name: /Bima/ }).click();
  await expect(page.getByText(/^Terkunci sampai \d{2}\.\d{2} WIB\.$/)).toBeVisible();
  await page.getByRole('button', { name: /Sari/ }).click();
  await expect(page.getByText('PIN diblokir, minta Manager/Owner membuka.')).toBeVisible();
  const pad = page.getByRole('group', { name: 'Keypad PIN' });
  await expect(pad.getByRole('button', { name: '1', exact: true })).toBeDisabled();

  await page.evaluate(() => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.throttleDevice('A_SNP_K1');
  });
  await page.getByRole('button', { name: /Rina/ }).click();
  await typePin(page, '900001');
  await expect(
    page.getByText(/^Terlalu banyak PIN salah di tablet ini, coba lagi pukul \d{2}\.\d{2} WIB\.$/),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/pos\/login$/);
});

// CORE_IAM-002 AC6: Owner membuka PIN lewat menu Staf + alasan, lalu staf itu login lagi.
test('Owner membuka PIN staf yang diblokir', async ({ page }) => {
  await pairWith(page, [['Sari', 'blocked']]);
  await loginPin(page, 'Rina', '900001');
  await page.getByRole('link', { name: 'Staf' }).click();
  await expect(page).toHaveURL(/\/pos\/staff$/);

  await page.getByRole('button', { name: 'Buka kunci PIN Sari' }).click();
  await page.getByLabel('Alasan buka kunci PIN Sari').fill('Sari lupa PIN, dicek langsung');
  await page.getByRole('button', { name: 'Buka kunci', exact: true }).click();
  await expect(page.getByText('PIN Sari sudah dibuka.')).toBeVisible();

  await page.getByRole('button', { name: 'Kunci layar (Rina)' }).click();
  await expect(page).toHaveURL(/\/pos\/login$/);
  await expect(lockIcon(page, 'Sari')).toHaveCount(0);
  await loginPin(page, 'Sari', '111111');
  await expect(page.getByRole('button', { name: 'Kunci layar (Sari)' })).toBeVisible();
});
