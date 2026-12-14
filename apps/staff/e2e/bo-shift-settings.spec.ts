import { expect, test, type Page } from '@playwright/test';

// CORE_SHIFT-002 AC4 (MSW): bagian "Shift & kas" di halaman setelan outlet pada Galaxy Tab S4, iPad, dan Pixel 7.
// Input Rupiah berformat ribuan (Rp200.000), sakelar hitung buta dengan penjelasan singkat, keterangan "Berlaku untuk
// shift berikutnya", validasi rentang, Manager hanya-baca, target ketuk ≥44 px.

async function login(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
}

async function openShiftSettings(page: Page, email: string) {
  await login(page, email);
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(/\/backoffice\/outlets\/[0-9a-f-]+\/settings$/);
  const region = page.getByRole('region', { name: 'Shift & kas' });
  await expect(region.getByLabel('Kas awal default')).toHaveValue('Rp0');
  return region;
}

test('Owner: input Rupiah ribuan, sakelar hitung buta, validasi & simpan setelan shift', async ({
  page,
}) => {
  const region = await openShiftSettings(page, 'rina@kota.id');

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);

  await expect(region).toContainText('Berlaku untuk shift berikutnya');
  await expect(region).toContainText('tanpa melihat saldo kas menurut sistem terlebih dahulu');

  const opening = region.getByLabel('Kas awal default');
  const tolerance = region.getByLabel('Toleransi selisih kas');
  const cashOut = region.getByLabel('Batas kas keluar tanpa persetujuan');
  const blindClose = region.getByRole('switch', { name: 'Hitung buta saat tutup shift' });
  const delay = region.getByLabel('Jeda tutup hari otomatis');
  const save = region.getByRole('button', { name: 'Simpan setelan shift' });

  for (const el of [opening, blindClose, delay, save]) {
    await el.scrollIntoViewIfNeeded();
    expect((await el.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  // Validasi batas atas menonaktifkan Simpan.
  await delay.fill('400');
  await expect(region).toContainText('0–360 menit');
  await expect(save).toBeDisabled();

  // Isi nilai AC1: Rp200.000, Rp5.000, Rp50.000, hitung buta false, jeda 30 mnt.
  await opening.fill('200000');
  await expect(opening).toHaveValue('Rp200.000');
  await tolerance.fill('5000');
  await expect(tolerance).toHaveValue('Rp5.000');
  await cashOut.fill('50000');
  await expect(cashOut).toHaveValue('Rp50.000');
  await blindClose.click();
  await expect(blindClose).toHaveAttribute('aria-checked', 'false');
  await delay.fill('30');

  await expect(save).toBeEnabled();
  await save.click();
  await expect(region.getByRole('status')).toContainText('Berlaku untuk shift berikutnya');
  await expect(save).toBeDisabled();

  // Pindah ke Kemang lalu kembali ke Senopati → perubahan bertahan.
  await page.getByRole('combobox', { name: 'Outlet' }).selectOption({ label: 'Kemang · KMG' });
  await expect(opening).toHaveValue('Rp0');
  await page.getByRole('combobox', { name: 'Outlet' }).selectOption({ label: 'Senopati · SNP' });
  await expect(opening).toHaveValue('Rp200.000');
  await expect(blindClose).toHaveAttribute('aria-checked', 'false');
});

test('Manager: bagian shift & kas hanya-baca tanpa tombol Simpan', async ({ page }) => {
  const region = await openShiftSettings(page, 'mila@kota.id');
  await expect(region.getByRole('note')).toContainText('Hanya-baca');
  await expect(region.getByLabel('Kas awal default')).toBeDisabled();
  await expect(region.getByLabel('Toleransi selisih kas')).toBeDisabled();
  await expect(region.getByLabel('Batas kas keluar tanpa persetujuan')).toBeDisabled();
  await expect(region.getByRole('switch', { name: 'Hitung buta saat tutup shift' })).toBeDisabled();
  await expect(region.getByLabel('Jeda tutup hari otomatis')).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Simpan setelan shift' })).toHaveCount(0);
});
