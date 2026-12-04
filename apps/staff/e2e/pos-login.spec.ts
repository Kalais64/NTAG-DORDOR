import { expect, test } from '@playwright/test';

import { loginPin, pairMockDevice, typePin } from './helpers';

// CORE_IAM-001 AC5: pilih nama → 6 digit → login otomatis; salah PIN menampilkan sisa percobaan.
test('login PIN kasir', async ({ page }) => {
  await pairMockDevice(page);
  await expect(page.getByRole('button', { name: /Sari/ })).toBeVisible();

  await loginPin(page, 'Sari', '123456');
  await expect(page.getByText('PIN salah. Sisa percobaan: 4.')).toBeVisible();

  await typePin(page, '111111');
  await expect(page).not.toHaveURL(/\/pos\/login$/);
  await expect(page.getByRole('button', { name: 'Kunci layar (Sari)' })).toBeVisible();
});
