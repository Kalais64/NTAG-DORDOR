import { expect, test, type Page } from '@playwright/test';

import { loginPin } from '../helpers';

// E2E E1 terhadap API nyata (bukan MSW): pasang token perangkat cetakan `db:seed:e1` → login PIN → buka shift
// (bila belum) → order tunai uang pas → nota. Dua kafe: KOTA (A·SNP·K1, Sari) dan SINAR (B·SNP·K1, Dewi).
// Jalankan: `E2E_API=1 E2E_DEVICE_TOKEN_KOTA=<token> E2E_DEVICE_TOKEN_SINAR=<token> pnpm e2e:api`.
const CAFES = [
  { cafe: 'KOTA', env: 'E2E_DEVICE_TOKEN_KOTA', outlet: 'Senopati · SNP · WIB', staff: 'Sari' },
  { cafe: 'SINAR', env: 'E2E_DEVICE_TOKEN_SINAR', outlet: 'Pettarani · SNP · WITA', staff: 'Dewi' },
] as const;
const PIN = process.env.E2E_PIN ?? '111111';

test.skip(
  process.env.E2E_API !== '1',
  'E2E API nyata dilewati: set E2E_API=1 (+ token perangkat dari `db:seed:e1`) lalu `pnpm e2e:api`.',
);

async function pairDevice(page: Page, token: string) {
  await page.goto('/pos/dev-device');
  await page.getByLabel('Token perangkat').fill(token);
  await page.getByRole('button', { name: 'Simpan token' }).click();
  await expect(page).toHaveURL(/\/pos\/login$/);
}

for (const c of CAFES) {
  test(`${c.cafe}: login PIN → buka shift → order tunai → nota`, async ({ page }) => {
    const token = process.env[c.env];
    if (!token)
      throw new Error(`${c.env} kosong: tempel token ${c.cafe} dari keluaran db:seed:e1.`);

    await pairDevice(page, token);
    await expect(page.getByLabel('Outlet')).toHaveText(c.outlet);
    await loginPin(page, c.staff, PIN);

    // Shift bisa sudah terbuka dari run sebelumnya (DB lokal persisten).
    const openShift = page.getByRole('button', { name: 'Buka Shift' });
    const pay = page.getByRole('button', { name: /^Bayar/ });
    await expect(openShift.or(pay)).toBeVisible();
    if (await openShift.isVisible()) await openShift.click();

    await page
      .getByRole('button', { name: /^Tambah / })
      .first()
      .click();
    await page.getByRole('button', { name: 'Uang pas' }).click();
    await pay.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('LUNAS');
    await expect(dialog).toContainText(/SNP-K1-\d{4}/);
    await expect(dialog).toContainText('Rp0');
    await dialog.getByRole('button', { name: 'Order baru' }).click();
    await expect(page.getByText('Ketuk menu untuk menambah item.')).toBeVisible();
  });
}
