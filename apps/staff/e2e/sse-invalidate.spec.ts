import { expect, test } from '@playwright/test';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';

import type { MockControl } from '../mocks/browser';
import { loginPin, pairMockDevice } from './helpers';

// QA-SIT01-01 (MSW, Chromium + WebKit): saat POS terbuka (SSE aktif), event `TaxSettingsChanged` dan
// `CatalogChanged` langsung membatalkan cache katalog sehingga total di layar & pembayaran mengikuti server
// tanpa memuat ulang halaman.
test('SSE TaxSettingsChanged & CatalogChanged memperbarui total POS tanpa muat ulang', async ({
  page,
}) => {
  let streams = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.endsWith('/stream')) streams += 1;
  });

  await pairMockDevice(page, 'A · KMG · K1');
  await loginPin(page, 'Joko', '333333');
  await page.getByRole('button', { name: 'Buka Shift' }).click();
  await expect(page).toHaveURL(/\/pos$/);
  await expect.poll(() => streams).toBeGreaterThanOrEqual(1);
  await expect(page.locator('header [data-net]')).toHaveAttribute('data-net', 'ok');

  // Repro QA-SIT01-01: KMG awal SC 0% (Medium Rp32.000 + Large Rp38.000 + PB1 10% = Rp77.000).
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }).click();
  await expect(page.getByRole('button', { name: 'Bayar Rp77.000' })).toBeVisible();

  // BO menaikkan SC 0% → 5% (TaxSettingsChanged via SSE): total di layar otomatis menjadi Rp80.850.
  await page.evaluate((outletId) => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.setTaxSettings(outletId, {
      scBp: 500,
    });
  }, I.outlet.A_KMG);
  const payAfterTax = page.getByRole('button', { name: 'Bayar Rp80.850' });
  await expect(payAfterTax).toBeVisible();

  // Bayar dengan Uang pas berhasil (tanpa 422 INSUFFICIENT_TENDER).
  await page.getByRole('button', { name: 'Uang pas', exact: true }).click();
  await payAfterTax.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('LUNAS · NOTA');
  await expect(dialog).toContainText('Rp80.850');
  await dialog.getByRole('button', { name: 'Order baru' }).click();

  // CatalogChanged: harga Medium naik Rp32.000 → Rp40.000 saat item sudah di keranjang → total ikut berubah.
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }).click();
  await expect(page.getByRole('button', { name: 'Bayar Rp80.850' })).toBeVisible();

  await page.evaluate(
    ([outletId, variantId]) => {
      (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.setVariantPrice(
        outletId,
        variantId,
        40000,
      );
    },
    [I.outlet.A_KMG, I.catalogA.medium] as const,
  );
  await expect(
    page.getByRole('button', { name: /Tambah Aren Palm Latte Medium Rp40\.000/ }),
  ).toBeVisible();
  const payAfterCatalog = page.getByRole('button', { name: 'Bayar Rp90.090' });
  await expect(payAfterCatalog).toBeVisible();
  await page.getByRole('button', { name: 'Uang pas', exact: true }).click();
  await payAfterCatalog.click();
  await expect(page.getByRole('dialog')).toContainText('Rp90.090');
});
