import { expect, test, type Page } from '@playwright/test';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';

import type { MockControl } from '../mocks/browser';

// CORE_POS-005 AC4 (MSW): halaman setelan outlet, bagian "Pajak & service charge". Contoh nota berubah tanpa request,
// simpan → "Berlaku untuk order baru", 409 → "Setelan diubah orang lain, muat ulang", Manager hanya-baca, navigasi
// dasbor → setelan, dan 403 Manager di outlet yang tidak ditugaskan.
const settingsUrl = (outletId: string) => new RegExp(`/backoffice/outlets/${outletId}/settings$`);

async function login(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
}

async function openSettings(page: Page, email: string) {
  await login(page, email);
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

test('dasbor → "Setelan outlet" membuka outlet terpilih dengan bagian pajak', async ({ page }) => {
  await login(page, 'rina@kota.id');
  await expect(page.getByRole('combobox', { name: 'Outlet' })).toHaveValue(I.outlet.A_SNP);
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(settingsUrl(I.outlet.A_SNP));
  await expect(page.getByRole('heading', { level: 1, name: 'Setelan Senopati' })).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 2, name: 'Pajak & service charge' }),
  ).toBeVisible();
});

test('Manager membuka setelan outlet KMG (tidak ditugaskan) → pesan 403, tanpa bagian', async ({
  page,
}) => {
  await openSettings(page, 'mila@kota.id');
  const taxCalls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/tax-settings')) taxCalls.push(r.url());
  });
  // Tautan langsung tanpa muat ulang (reload me-reset MSW): `pushState` dipantau history TanStack Router.
  await page.evaluate((path) => {
    window.history.pushState(null, '', path);
  }, `/backoffice/outlets/${I.outlet.A_KMG}/settings`);
  await expect(page).toHaveURL(settingsUrl(I.outlet.A_KMG));
  await expect(page.getByRole('alert')).toContainText(
    'Akun ini tidak punya izin melihat setelan outlet ini.',
  );
  await expect(page.getByRole('region')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Outlet' }).getByRole('option')).toHaveText([
    'Pilih outlet',
    'Senopati · SNP',
  ]);
  expect(taxCalls).toEqual([]);
});
