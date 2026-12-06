import { expect, test, type Page } from '@playwright/test';

import { loginPin, pairMockDevice } from './helpers';

/** Tanpa scroll horizontal, tanpa teks tombol terpotong, target sentuh ≥44px (kontrol yang terlihat). */
async function expectTabletLayout(page: Page) {
  const issues = await page.evaluate(() => {
    const out: string[] = [];
    const root = document.scrollingElement ?? document.documentElement;
    if (root.scrollWidth > window.innerWidth)
      out.push(`scroll horizontal ${String(root.scrollWidth)}`);
    for (const el of document.querySelectorAll<HTMLElement>('button, input, textarea')) {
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

/** Isi keranjang tersimpan (IndexedDB) dengan `n` baris; katalog fixture hanya punya 2 varian. */
async function seedCart(page: Page, n: number) {
  const names = ['Es Kopi Susu Gula Aren Extra Shot Oat Milk', 'Americano', 'Croissant Butter'];
  const lines = Array.from({ length: n }, (_, i) => ({
    variantId: `0190f000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    productName: names[i % names.length] ?? 'Produk',
    variantName: i % 2 ? 'Large' : 'Medium',
    unitPrice: '25000',
    taxable: true,
    qty: 1,
  }));
  const data = JSON.stringify({
    lines,
    tendered: null,
    serviceType: 'take_away',
    label: '',
    pending: null,
  });
  await page.evaluate(
    (value) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('seduhin-staff');
        open.onerror = () => {
          reject(new Error('IndexedDB'));
        };
        open.onsuccess = () => {
          const tx = open.result.transaction('cart', 'readwrite');
          tx.objectStore('cart').put({ id: 'current', data: value });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    data,
  );
}

/** Pasang perangkat, isi keranjang tersimpan `n` baris, muat ulang, lalu login + buka shift. */
async function cashierWithLines(page: Page, n: number) {
  await pairMockDevice(page);
  await expectTabletLayout(page);
  await seedCart(page, n);
  await page.reload();
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();
  await expect(page).toHaveURL(/\/pos$/);
  await expect(page.getByRole('list', { name: 'Item' }).getByRole('listitem')).toHaveCount(n);
}

// CORE_POS-003 AC5: tanpa menggulir, "Uang pas" dan Bayar terlihat penuh (≤5 ketuk); hanya daftar item yang
// menggulir. Empat proyek: Galaxy Tab S4 / iPad gen 7, landscape + portrait.
test('layar kasir 3 item: Uang pas + Bayar terlihat tanpa gulir', async ({ page }, info) => {
  await cashierWithLines(page, 3);
  const exact = page.getByRole('button', { name: 'Uang pas', exact: true });
  const pay = page.getByRole('button', { name: /^Bayar/ });
  await expect(exact).toBeInViewport({ ratio: 1 });
  await expect(pay).toBeInViewport({ ratio: 1 });
  await exact.click();
  await expect(pay).toBeEnabled();
  await expect(pay).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectTabletLayout(page);

  // Bukti untuk pemilik: E2E_EVIDENCE_DIR=<folder> menyimpan screenshot per proyek.
  const dir = process.env.E2E_EVIDENCE_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${info.project.name}-kasir.jpg`, quality: 80 });
});

test('layar kasir 10 item: daftar menggulir, Uang pas + Bayar tetap terlihat', async ({ page }) => {
  await cashierWithLines(page, 10);
  const list = page.getByRole('list', { name: 'Item' });
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByRole('button', { name: 'Uang pas', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByRole('button', { name: /^Bayar/ })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectTabletLayout(page);
});

// Pra-pilot (review PR #5): di Galaxy Tab S4 landscape daftar hanya memuat ±1,5 baris sehingga item baru bisa tak
// terlihat → risiko salah order. Item yang ditambah selalu digulir ke dalam layar dan disorot.
test('keranjang 3 item + item ke-4: baris baru terlihat, Uang pas + Bayar tetap terlihat', async ({
  page,
}, info) => {
  await cashierWithLines(page, 3);
  await page.getByRole('button', { name: /^Tambah Aren Palm Latte Medium/ }).click();
  const rows = page.getByRole('list', { name: 'Item' }).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3)).toContainText('Aren Palm Latte');
  await expect(rows.nth(3)).toBeInViewport({ ratio: 1 });
  const dir = process.env.E2E_EVIDENCE_DIR;
  if (dir)
    await page.screenshot({ path: `${dir}/${info.project.name}-item-ke-4.jpg`, quality: 80 });
  await expect(page.getByRole('button', { name: 'Uang pas', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByRole('button', { name: /^Bayar/ })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectTabletLayout(page);
});

// Layar pendek (tinggi ≤760px, mis. Galaxy Tab S4 landscape): rincian SC/PB1/pembulatan diringkas menjadi satu
// baris "Total" yang bisa dibuka, sehingga ≥3 baris item terlihat. Layar tinggi tetap menampilkan rincian penuh.
test('≥3 baris item terlihat; rincian total ringkas di layar pendek', async ({ page }, info) => {
  await cashierWithLines(page, 10);
  const rows = page.getByRole('list', { name: 'Item' }).getByRole('listitem');
  for (const i of [0, 1, 2]) await expect(rows.nth(i)).toBeInViewport({ ratio: 1 });
  const exact = page.getByRole('button', { name: 'Uang pas', exact: true });
  const pay = page.getByRole('button', { name: /^Bayar/ });
  const total = page.getByRole('group', { name: 'Total' });
  const dir = process.env.E2E_EVIDENCE_DIR;
  if ((page.viewportSize()?.height ?? 0) <= 760) {
    const toggle = total.getByRole('button', { name: /^Total/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(total.getByText('Subtotal')).toHaveCount(0);
    if (dir)
      await page.screenshot({ path: `${dir}/${info.project.name}-ringkas.jpg`, quality: 80 });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(total.getByText('Subtotal')).toBeVisible();
    await expect(total.getByText('PB1 10%')).toBeVisible();
    if (dir)
      await page.screenshot({ path: `${dir}/${info.project.name}-rincian.jpg`, quality: 80 });
  } else {
    await expect(total.getByRole('button')).toHaveCount(0);
    await expect(total.getByText('Subtotal')).toBeVisible();
  }
  await expect(exact).toBeInViewport({ ratio: 1 });
  await expect(pay).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectTabletLayout(page);
});
