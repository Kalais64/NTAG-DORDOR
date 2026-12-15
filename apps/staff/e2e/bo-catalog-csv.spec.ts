import { readFile } from 'node:fs/promises';

import { expect, test, type Locator, type Page } from '@playwright/test';
import { MENU_CSV_COLUMNS, MODIFIER_CSV_COLUMNS, toCsv } from '@seduhin/contracts';

// CORE_CATALOG-002 AC5 (MSW, Chromium + WebKit tablet & HP): /backoffice/catalog — pilihan pemisah diingat perangkat,
// unduh & unggah CSV (termasuk Safari iPad/WebKit), pratinjau galat per baris (MIN_SELECT_UNSATISFIABLE), Terapkan,
// urutan petunjuk "modifier dulu, lalu menu", dan target ketuk ≥44 px tanpa gulir mendatar.
async function openCatalog(page: Page, email: string) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await page.getByRole('link', { name: 'Katalog', exact: true }).click();
  await expect(page).toHaveURL(/\/backoffice\/catalog$/);
  await expect(page.getByRole('heading', { name: 'Modifier (modifier.csv)' })).toBeVisible();
}

const section = (page: Page, name: string) => page.getByRole('region', { name });
const overflowX = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function expectTapTargets(scope: Locator) {
  const targets = scope.locator('button, label[for]');
  expect(await targets.count()).toBeGreaterThan(0);
  for (const el of await targets.all()) {
    const box = await el.boundingBox();
    expect(box?.height, await el.innerText()).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
}

test('Owner: pemisah diingat, unduh CSV (BOM), pratinjau galat baris, lalu terapkan modifier & menu', async ({
  page,
}) => {
  await openCatalog(page, 'rina@kota.id');
  await expect(page.getByText(/modifier dulu, lalu menu/i)).toBeVisible();
  await expectTapTargets(page.getByRole('main'));
  expect(await overflowX(page)).toBe(0);

  // 1) Default Excel Indonesia (;) → unduh menu.csv (UTF-8 BOM + pemisah `;`).
  await expect(page.getByRole('radio', { name: 'Excel Indonesia (;)' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const menuBox = section(page, 'Menu (menu.csv)');
  const [menuDl] = await Promise.all([
    page.waitForEvent('download'),
    menuBox.getByRole('button', { name: 'Unduh menu.csv' }).click(),
  ]);
  expect(menuDl.suggestedFilename()).toBe('menu.csv');
  const menuPath = await menuDl.path();
  expect(menuPath).toBeTruthy();
  const menuBytes = await readFile(menuPath);
  expect([...menuBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const menuText = new TextDecoder('utf-8').decode(menuBytes);
  expect(menuText).toContain('sku;category;product');
  expect(menuText).toContain('Aren Palm Latte');

  // 2) Ganti ke Google Sheets (,) → diingat perangkat (navigasi bolak-balik tetap tersimpan), unduh modifier.csv.
  await page.getByRole('radio', { name: 'Google Sheets (,)' }).click();
  await page.getByRole('link', { name: 'Dasbor' }).click();
  await page.getByRole('link', { name: 'Katalog', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Google Sheets (,)' })).toHaveAttribute(
    'aria-checked',
    'true',
  );

  const modBox = section(page, 'Modifier (modifier.csv)');
  const [modDl] = await Promise.all([
    page.waitForEvent('download'),
    modBox.getByRole('button', { name: 'Unduh modifier.csv' }).click(),
  ]);
  expect(modDl.suggestedFilename()).toBe('modifier.csv');
  const modBytes = await readFile(await modDl.path());
  expect(new TextDecoder('utf-8').decode(modBytes)).toContain('group_code,group_name,min_select');

  // 3) Unggah modifier dengan galat MIN_SELECT_UNSATISFIABLE → pratinjau tabel galat, Terapkan tetap nonaktif.
  const modInput = modBox.locator('input[type="file"]');
  await expect(modInput).toHaveAttribute('accept', '.csv,text/csv');
  const modApply = modBox.getByRole('button', { name: 'Terapkan' });
  await expect(modApply).toBeDisabled();

  const badMod = toCsv([
    MODIFIER_CSV_COLUMNS,
    ['', 'Extra Shot', '2', '2', '1', '1', '', '1 Shot', '5000', 'tidak', '1', 'active'],
  ]);
  await modInput.setInputFiles({
    name: 'modifier.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(badMod, 'utf-8'),
  });
  await expect(modBox.getByRole('table')).toContainText('MIN_SELECT_UNSATISFIABLE');
  await expect(modBox.getByRole('table')).toContainText('min_select');
  await expect(modApply).toBeDisabled();
  expect(await overflowX(page)).toBe(0);

  // 4) Perbaiki & unggah ulang modifier valid → Terapkan aktif → terapkan → hasil ringkas.
  const goodMod = toCsv([
    MODIFIER_CSV_COLUMNS,
    ['G10001', 'Level Es', '1', '1', '1', '1', 'O10001', 'Normal Ice', '0', 'ya', '1', 'active'],
    ['', 'Gula', '1', '1', '1', '2', '', 'Normal Sugar', '0', 'ya', '1', 'active'],
  ]);
  await modInput.setInputFiles({
    name: 'modifier.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(goodMod, 'utf-8'),
  });
  await expect(modBox.getByRole('status')).toContainText('siap diterapkan');
  await expect(modApply).toBeEnabled();
  await modApply.click();
  await expect(modBox.getByRole('status')).toContainText('berhasil diterapkan');
  await expect(modBox.getByRole('status')).toContainText('Dibuat');
  await expect(modApply).toBeDisabled();

  // 5) Unggah menu valid (ubah harga + tambah item) → pratinjau → Terapkan.
  const goodMenu = toCsv(
    [
      MENU_CSV_COLUMNS,
      [
        'V10001',
        'Kopi',
        'Aren Palm Latte',
        'Regular',
        '32000',
        'ya',
        'ya',
        'ya',
        'G10001',
        '1',
        'active',
      ],
      [
        'V10002',
        'Kopi',
        'Aren Palm Latte',
        'Large',
        '39.000',
        'tidak',
        'ya',
        'ya',
        'G10001',
        '1',
        'active',
      ],
      ['', 'Kopi', 'Es Kopi Susu', 'Regular', '25000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ],
    'semicolon',
  );
  const menuApply = menuBox.getByRole('button', { name: 'Terapkan' });
  await menuBox.locator('input[type="file"]').setInputFiles({
    name: 'menu.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(goodMenu, 'utf-8'),
  });
  await expect(menuBox.getByRole('status')).toContainText('siap diterapkan');
  await expect(menuApply).toBeEnabled();
  await menuApply.click();
  await expect(menuBox.getByRole('status')).toContainText('berhasil diterapkan');
});

test('Manager per outlet (Mila): ditolak 403 saat mengunduh katalog brand', async ({ page }) => {
  await openCatalog(page, 'mila@kota.id');
  const menuBox = section(page, 'Menu (menu.csv)');
  await menuBox.getByRole('button', { name: 'Unduh menu.csv' }).click();
  await expect(menuBox.getByRole('alert')).toContainText('seluruh brand');
});
