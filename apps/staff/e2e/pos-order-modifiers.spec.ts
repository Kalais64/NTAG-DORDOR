import { expect, test, type Page } from '@playwright/test';

import { loginPin, pairMockDevice } from './helpers';

async function expectTouchTargets(page: Page) {
  const issues = await page.evaluate(() => {
    const out: string[] = [];
    const root = document.scrollingElement ?? document.documentElement;
    if (root.scrollWidth > window.innerWidth)
      out.push(`scroll horizontal ${String(root.scrollWidth)}`);
    for (const el of document.querySelectorAll<HTMLElement>('[role="dialog"] button')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = el.getAttribute('aria-label') ?? el.textContent;
      if (r.height < 44 || r.width < 44)
        out.push(
          `target kecil "${name}" ${String(Math.round(r.width))}x${String(Math.round(r.height))}`,
        );
      if (el.scrollWidth > el.clientWidth + 1) out.push(`teks terpotong "${name}"`);
    }
    return out;
  });
  expect(issues).toEqual([]);
}

// CORE_POS-007 AC5 (MSW, Chromium Android + WebKit iPad): sheet modifier, default, validasi per grup,
// edit pertahankan pilihan, target sentuh ≥44px, bayar tunai → nota memuat modifier & total benar.
test('sheet modifier, edit baris, target sentuh ≥44px, dan bayar tunai sampai nota', async ({
  page,
}) => {
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();

  // Produk tanpa modifier langsung masuk keranjang.
  await page.getByRole('button', { name: /Tambah Aren Palm Latte Medium/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Kosongkan' }).click();

  // Ketuk Caffè Latte Large → sheet modifier terbuka dengan Fresh Milk terpilih default.
  await page.getByRole('button', { name: /Tambah Caffè Latte Large/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Caffè Latte' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('radio', { name: 'Fresh Milk' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expectTouchTargets(page);

  // Pilih 3 topping pada grup maks 2 → galat per grup & tombol Tambah nonaktif.
  const topping = sheet.getByRole('region', { name: 'Topping' });
  await topping.getByRole('checkbox', { name: /Boba/ }).click();
  await topping.getByRole('checkbox', { name: /Jelly/ }).click();
  await topping.getByRole('checkbox', { name: /Whipped Cream/ }).click();
  await expect(topping.getByRole('alert')).toContainText('Maksimal 2');
  const confirm = sheet.getByRole('button', { name: /^Tambah ·/ });
  await expect(confirm).toBeDisabled();
  await topping.getByRole('checkbox', { name: /Boba/ }).click();
  await topping.getByRole('checkbox', { name: /Jelly/ }).click();
  await topping.getByRole('checkbox', { name: /Whipped Cream/ }).click();

  // Pilih Oat Milk (+Rp8.000) + 2× Extra Shot (+Rp12.000) → harga baris Rp58.000.
  await sheet.getByRole('radio', { name: /Oat Milk/ }).click();
  const addShot = sheet.getByRole('button', { name: 'Tambah Extra Shot' });
  await addShot.click();
  await addShot.click();
  await expect(addShot).toBeDisabled();
  await expect(confirm).toContainText('Rp58.000');
  await confirm.click();
  await expect(sheet).toHaveCount(0);

  // Baris keranjang tampilkan ringkasan modifier; ketuk baris untuk ubah mempertahankan pilihan tersimpan.
  const row = page.getByRole('list', { name: 'Item' }).getByRole('listitem').first();
  await expect(row).toContainText('Oat Milk (+Rp8.000), Extra Shot ×2 (+Rp12.000)');
  await row.getByRole('button', { name: /Ubah Caffè Latte Large/ }).click();
  const editSheet = page.getByRole('dialog', { name: 'Caffè Latte' });
  await expect(editSheet.getByRole('radio', { name: /Oat Milk/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(editSheet.getByLabel('Jumlah Extra Shot')).toHaveText('2');
  await editSheet.getByRole('button', { name: /^Simpan ·/ }).click();

  // Naikkan qty ke 2 → total Rp133.500 (AC1/AC5); bayar Rp150.000 → kembalian Rp16.500 & nota tampil modifier.
  await row.getByRole('button', { name: 'Tambah Large' }).click();
  await expect(page.getByLabel('Total', { exact: true })).toContainText('Rp133.500');
  await page.getByLabel('Uang tunai', { exact: true }).fill('150000');
  await page.getByRole('button', { name: 'Bayar Rp133.500' }).click();

  const receipt = page.getByRole('dialog');
  await expect(receipt).toContainText('SNP-K1-0001');
  await expect(receipt).toContainText('Oat Milk (+Rp8.000), Extra Shot ×2 (+Rp12.000)');
  await expect(receipt).toContainText('Rp16.500');
  await receipt.getByRole('button', { name: 'Order baru' }).click();
  await expect(page.getByText('Ketuk menu untuk menambah item.')).toBeVisible();
});
