import { expect, type Page } from '@playwright/test';

/** Pasang perangkat contoh MSW (mis. `A · SNP · K1`) lewat halaman dev. */
export async function pairMockDevice(page: Page, name = 'A · SNP · K1') {
  await page.goto('/pos/dev-device');
  await page.getByRole('button', { name, exact: true }).click();
  await expect(page).toHaveURL(/\/pos\/login$/);
}

export async function typePin(page: Page, pin: string) {
  const pad = page.getByRole('group', { name: 'Keypad PIN' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
}

/** Pilih staf lalu ketik PIN (login otomatis di digit ke-6). */
export async function loginPin(page: Page, staff: string, pin: string) {
  await page.getByRole('button', { name: staff }).click();
  await typePin(page, pin);
}
