import { expect, test } from '@playwright/test';

import { loginPin, pairMockDevice } from './helpers';

// CORE_SHIFT-001 AC5: kas awal Rp200.000 dari setelan, bisa diubah, "Buka Shift" → kasir; offline → nonaktif.
test('buka shift dari layar kasir', async ({ page, context }) => {
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');

  await expect(page).toHaveURL(/\/pos\/shift\/open$/);
  await expect(page.getByLabel('Kas awal')).toHaveText('Rp200.000');

  await context.setOffline(true);
  await expect(page.getByText('Butuh koneksi untuk membuka shift.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buka Shift' })).toBeDisabled();
  await context.setOffline(false);

  await page.getByRole('button', { name: 'Buka Shift' }).dblclick();
  await expect(page).toHaveURL(/\/pos$/);
});
