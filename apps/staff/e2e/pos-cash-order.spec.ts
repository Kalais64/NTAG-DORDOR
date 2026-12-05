import { expect, test } from '@playwright/test';

import { loginPin, pairMockDevice } from './helpers';

// CORE_POS-003 AC5 (dengan MSW): login PIN → buka shift → order tunai → nota + kembalian.
test('order tunai dari login sampai nota', async ({ page }) => {
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();

  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Large/ }).click();
  const total = page.getByLabel('Total', { exact: true });
  await expect(total).toContainText('Rp80.500');
  // Layar pendek (tinggi ≤760px, Galaxy Tab S4 landscape): rincian SC/PB1/pembulatan dibuka dari baris Total.
  const details = total.getByRole('button', { name: /^Total/ });
  if ((await details.count()) > 0) await details.click();
  await expect(total).toContainText('−Rp350');

  const pay = page.getByRole('button', { name: /^Bayar/ });
  await expect(pay).toBeDisabled();
  await page.getByRole('button', { name: '100.000', exact: true }).click();
  await expect(page.getByText('Rp19.500')).toBeVisible();

  // Keranjang bertahan setelah layar dikunci dan login PIN ulang.
  await page.getByRole('button', { name: 'Kunci layar (Sari)' }).click();
  await loginPin(page, 'Sari', '111111');
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp80.500');

  await page.getByRole('button', { name: /^Bayar/ }).dblclick();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('SNP-K1-0001');
  await expect(dialog).toContainText('Rp19.500');
  await dialog.getByRole('button', { name: 'Order baru' }).click();
  await expect(page.getByText('Ketuk menu untuk menambah item.')).toBeVisible();
});
