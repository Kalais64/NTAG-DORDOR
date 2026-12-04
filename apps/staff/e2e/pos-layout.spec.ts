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

// CORE_POS-003 AC5: tombol Bayar terlihat tanpa scroll di tablet (landscape & portrait), keranjang penuh sekalipun.
test('layar kasir: Bayar terlihat tanpa scroll, tata letak tablet', async ({ page }, info) => {
  await pairMockDevice(page);
  await expectTabletLayout(page);
  await loginPin(page, 'Sari', '111111');
  await page.getByRole('button', { name: 'Buka Shift' }).click();
  await expect(page).toHaveURL(/\/pos$/);

  const add = page.getByRole('button', { name: /^Tambah Aren Palm Latte/ });
  for (let i = 0; i < 4; i += 1) await add.nth(i % 2).click();
  await page.getByRole('button', { name: 'Uang pas', exact: true }).click();

  // Dari posisi paling atas (tanpa scroll), Bayar + kembalian sudah terlihat penuh.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await expect(page.getByRole('button', { name: /^Bayar/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('Kembalian')).toBeInViewport();
  await expectTabletLayout(page);

  // Bukti untuk pemilik: E2E_EVIDENCE_DIR=<folder> menyimpan screenshot per proyek.
  const dir = process.env.E2E_EVIDENCE_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${info.project.name}-kasir.jpg`, quality: 80 });
});
