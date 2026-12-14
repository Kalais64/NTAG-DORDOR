import { expect, test, type Page } from '@playwright/test';

// CORE_IAM-009 AC4 (MSW): bagian "Profil & struk" di halaman setelan outlet pada Galaxy Tab S4, iPad, dan Pixel 7.
// Pratinjau teks struk 32/48 kolom berubah saat mengetik tanpa request, keterangan "Jam tutup hari baru berlaku besok
// (tanggal)", zona waktu terkunci bila outlet sudah aktif, Manager hanya-baca, target ketuk ≥44 px.

async function login(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
}

async function openProfile(page: Page, email: string) {
  await login(page, email);
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(/\/backoffice\/outlets\/[0-9a-f-]+\/settings$/);
  const region = page.getByRole('region', { name: 'Profil & struk' });
  await expect(region.getByLabel('Nama outlet')).toHaveValue('Senopati');
  return region;
}

test('Owner: pratinjau struk 32/48 kolom lokal, zona terkunci, simpan & jadwal jam tutup hari', async ({
  page,
}) => {
  const region = await openProfile(page, 'rina@kota.id');

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);

  // Zona waktu terkunci pada outlet aktif.
  await expect(region.getByLabel('Zona waktu')).toBeDisabled();
  await expect(region).toContainText('Zona waktu terkunci karena outlet sudah aktif');

  // Pratinjau struk 32/48 kolom berubah langsung saat mengetik tanpa request API.
  const preview = region.getByRole('complementary', { name: 'Pratinjau struk' });
  await expect(preview).toContainText('PRATINJAU STRUK · 32 KOLOM');

  const apiCalls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/')) apiCalls.push(r.url());
  });

  const footer = region.getByLabel('Teks kaki struk');
  await footer.fill('Terima kasih!\nFollow @kotacoffee');
  await expect(preview).toContainText('Follow @kotacoffee');

  const col48 = preview.getByRole('radio', { name: '48 kolom (80 mm)' });
  await col48.click();
  await expect(preview).toContainText('PRATINJAU STRUK · 48 KOLOM');
  expect(apiCalls).toEqual([]);

  // Target sentuh ≥44 px.
  const cutoff = region.getByLabel('Jam tutup hari');
  const save = region.getByRole('button', { name: 'Simpan profil' });
  for (const el of [region.getByLabel('Nama outlet'), cutoff, col48, save]) {
    await el.scrollIntoViewIfNeeded();
    expect((await el.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  // Ubah jam tutup hari → simpan → keterangan "Jam tutup hari baru berlaku besok (tanggal)".
  await cutoff.fill('03:00');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(region.getByRole('status')).toContainText('Jam tutup hari baru berlaku besok');
  const banner = region.getByRole('group', { name: 'Jadwal perubahan jam tutup hari' });
  await expect(banner).toContainText('Jam tutup hari baru berlaku besok');
  await expect(banner).toContainText('03:00');
  await expect(save).toBeDisabled();
});

test('Manager: bagian profil & struk hanya-baca tanpa tombol Simpan', async ({ page }) => {
  const region = await openProfile(page, 'mila@kota.id');
  await expect(region.getByRole('note')).toContainText('Hanya-baca');
  await expect(region.getByLabel('Nama outlet')).toBeDisabled();
  await expect(region.getByLabel('Teks kepala struk')).toBeDisabled();
  await expect(region.getByLabel('Teks kaki struk')).toBeDisabled();
  await expect(region.getByLabel('Jam tutup hari')).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Simpan profil' })).toHaveCount(0);
});
