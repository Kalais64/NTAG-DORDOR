import { expect, test, type Page } from '@playwright/test';

import type { MockControl } from '../mocks/browser';

// CORE_POS-005 AC4 (MSW): halaman setelan outlet, bagian "Pajak & service charge". Contoh nota berubah tanpa request,
// simpan → "Berlaku untuk order baru", 409 → "Setelan diubah orang lain, muat ulang", Manager hanya-baca.
async function openSettings(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  // Navigasi di dalam aplikasi: muat ulang halaman ikut me-reset server tiruan MSW.
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(/\/backoffice\/outlets\/[0-9a-f-]+\/settings$/);
  const region = page.getByRole('region', { name: 'Pajak & service charge' });
  await expect(region.getByLabel('Tarif PB1', { exact: true })).toHaveValue('10');
  return region;
}

test('Owner: contoh nota lokal, simpan, lalu 409 dari perubahan orang lain', async ({ page }) => {
  const region = await openSettings(page, 'rina@kota.id');
  const receipt = region.getByRole('complementary', { name: 'Contoh nota' });
  await expect(receipt).toContainText('Rp110.000');

  const apiCalls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/')) apiCalls.push(r.url());
  });
  await region.getByLabel('Service charge', { exact: true }).fill('5');
  await region.getByRole('radio', { name: 'Ke bawah' }).click();
  await region.getByRole('radio', { name: 'Rp1.000' }).click();
  await expect(receipt).toContainText('Rp115.500');
  await expect(receipt).toContainText('−Rp500');
  await expect(receipt).toContainText('Rp115.000');
  expect(apiCalls).toEqual([]);

  // Target sentuh ≥44 px (tablet & HP).
  const save = region.getByRole('button', { name: 'Simpan' });
  for (const el of [save, region.getByRole('radio', { name: 'Ke bawah' })]) {
    expect((await el.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  await save.click();
  await expect(region.getByRole('status')).toContainText('Berlaku untuk order baru mulai sekarang');

  const outletId = /outlets\/([^/]+)\//.exec(page.url())?.[1] ?? '';
  await page.evaluate((id) => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.bumpTaxSettings(id);
  }, outletId);
  await region.getByLabel('Tarif PB1', { exact: true }).fill('5,5');
  await expect(receipt).toContainText('PB1 5,5%');
  await save.click();
  await expect(region.getByRole('alert')).toHaveText('Setelan diubah orang lain, muat ulang.');
  await region.getByRole('button', { name: 'Muat ulang' }).click();
  await expect(region.getByLabel('Service charge', { exact: true })).toHaveValue('7');
  await expect(region.getByRole('alert')).toHaveCount(0);
});

test('Manager: form hanya-baca tanpa tombol Simpan', async ({ page }) => {
  const region = await openSettings(page, 'mila@kota.id');
  await expect(region.getByRole('note')).toContainText('Hanya-baca');
  await expect(region.getByLabel('Tarif PB1', { exact: true })).toBeDisabled();
  await expect(region.getByRole('radio', { name: 'Ke bawah' })).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Simpan' })).toHaveCount(0);
});
