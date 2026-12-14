import { expect, test, type Page } from '@playwright/test';

// CORE_POS-006 AC4 (MSW): bagian "Metode bayar" di halaman setelan outlet pada Galaxy Tab S4, iPad, dan Pixel 7.
// Tunai terkunci aktif ("Selalu aktif untuk mode offline"), sakelar wajib no. referensi untuk non-tunai, isian label
// tervalidasi skema kontrak, simpan per bagian, Manager hanya-baca, target ketuk ≥44 px.

async function login(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
}

async function openPaymentMethods(page: Page, email: string) {
  await login(page, email);
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(/\/backoffice\/outlets\/[0-9a-f-]+\/settings$/);
  const region = page.getByRole('region', { name: 'Metode bayar' });
  await expect(region.getByRole('group', { name: 'Tunai' })).toBeVisible();
  return region;
}

test('Owner: Tunai terkunci, validasi label, ubah & simpan metode bayar, target ketuk ≥44 px', async ({
  page,
}) => {
  const region = await openPaymentMethods(page, 'rina@kota.id');

  // Tanpa horizontal overflow di tablet maupun HP (Pixel 7).
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);

  // Tunai terkunci aktif dengan keterangan offline dan tanpa wajib referensi.
  const cash = region.getByRole('group', { name: 'Tunai' });
  const cashSwitch = cash.getByRole('switch', { name: 'Aktif' });
  await expect(cashSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(cashSwitch).toBeDisabled();
  await expect(cash).toContainText('Selalu aktif untuk mode offline');
  await expect(cash.getByRole('switch', { name: 'Wajib no. referensi' })).toHaveCount(0);

  // Target sentuh ≥44 px untuk sakelar, input, dan tombol Simpan.
  const qris = region.getByRole('group', { name: 'QRIS' });
  const qrisActive = qris.getByRole('switch', { name: 'Aktif' });
  const qrisRef = qris.getByRole('switch', { name: 'Wajib no. referensi' });
  const edc = region.getByRole('group', { name: 'EDC' });
  const edcLabel = edc.getByLabel('Label');
  const save = region.getByRole('button', { name: 'Simpan metode bayar' });

  for (const el of [qrisActive, qrisRef, edcLabel, save]) {
    await el.scrollIntoViewIfNeeded();
    expect((await el.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  // Validasi label >30 karakter menonaktifkan Simpan.
  await edcLabel.fill('a'.repeat(31));
  await expect(edc).toContainText('Maksimal 30 karakter.');
  await expect(save).toBeDisabled();

  // Ubah QRIS nonaktif, EDC wajib referensi mati + label baru, GoFood aktif → Simpan.
  await qrisActive.click();
  await expect(qrisActive).toHaveAttribute('aria-checked', 'false');
  await edc.getByRole('switch', { name: 'Wajib no. referensi' }).click();
  await edcLabel.fill('Kartu Debit');
  const gofood = region.getByRole('group', { name: 'GoFood' });
  await gofood.getByRole('switch', { name: 'Aktif' }).click();

  await expect(save).toBeEnabled();
  await save.click();
  await expect(region.getByRole('status')).toHaveText('Setelan metode bayar tersimpan.');
  await expect(region.getByRole('group', { name: 'Kartu Debit' })).toBeVisible();
  await expect(save).toBeDisabled();

  // Pindah ke Kemang (nilai bawaan) lalu kembali ke Senopati (perubahan bertahan).
  await page.getByRole('combobox', { name: 'Outlet' }).selectOption({ label: 'Kemang · KMG' });
  await expect(region.getByRole('group', { name: 'EDC' })).toBeVisible();
  await expect(
    region.getByRole('group', { name: 'QRIS' }).getByRole('switch', { name: 'Aktif' }),
  ).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('combobox', { name: 'Outlet' }).selectOption({ label: 'Senopati · SNP' });
  await expect(region.getByRole('group', { name: 'Kartu Debit' })).toBeVisible();
  await expect(
    region.getByRole('group', { name: 'QRIS' }).getByRole('switch', { name: 'Aktif' }),
  ).toHaveAttribute('aria-checked', 'false');
});

test('Manager: bagian metode bayar hanya-baca tanpa tombol Simpan', async ({ page }) => {
  const region = await openPaymentMethods(page, 'mila@kota.id');
  await expect(region.getByRole('note')).toContainText('Hanya-baca');
  await expect(
    region.getByRole('group', { name: 'QRIS' }).getByRole('switch', { name: 'Aktif' }),
  ).toBeDisabled();
  await expect(
    region.getByRole('group', { name: 'EDC' }).getByRole('switch', { name: 'Wajib no. referensi' }),
  ).toBeDisabled();
  await expect(region.getByRole('group', { name: 'EDC' }).getByLabel('Label')).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Simpan metode bayar' })).toHaveCount(0);
});
