import { expect, test, type Page } from '@playwright/test';

import { pairMockDevice } from './helpers';

// Latar gradien penuh (Chrome & WebKit, POS & backoffice): pada halaman panjang yang digulir hingga bawah,
// pseudo-elemen `body::before` tetap fixed menutupi seluruh viewport tanpa terpotong di tengah.
async function expectFullBackdrop(page: Page, theme: 'light' | 'dark') {
  const state = await page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const before = getComputedStyle(document.body, '::before');
    return {
      theme: document.documentElement.dataset.theme,
      htmlBg: html.backgroundColor,
      bodyBg: body.backgroundColor,
      position: before.position,
      zIndex: before.zIndex,
      pointerEvents: before.pointerEvents,
      bgImage: before.backgroundImage,
      width: Math.round(Number.parseFloat(before.width)),
      height: Math.round(Number.parseFloat(before.height)),
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: (document.scrollingElement ?? document.documentElement).scrollWidth,
    };
  });
  expect(state.theme).toBe(theme);
  expect(state.htmlBg).toBe(theme === 'dark' ? 'rgb(4, 16, 24)' : 'rgb(243, 249, 242)');
  expect(state.bodyBg).toBe('rgba(0, 0, 0, 0)');
  expect(state.position).toBe('fixed');
  expect(state.zIndex).toBe('-1');
  expect(state.pointerEvents).toBe('none');
  expect(state.bgImage).toContain('radial-gradient');
  expect(state.bgImage).toContain('linear-gradient');
  expect(state.width).toBe(state.innerWidth);
  expect(state.height).toBe(state.innerHeight);
  expect(state.scrollWidth).toBeLessThanOrEqual(state.innerWidth);
}

test('backoffice setelan outlet (panjang, digulir) & POS: latar gradien penuh terang/gelap', async ({
  page,
}) => {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill('rina@kota.id');
  await page.getByLabel('Kata sandi').fill('kopi-pagi');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/backoffice$/);
  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page.getByRole('region', { name: 'Pajak & service charge' })).toBeVisible();
  const payment = page.getByRole('region', { name: 'Metode bayar' });
  await expect(payment.getByRole('heading', { name: 'Tunai' })).toBeVisible();

  // Pastikan halaman setelan memang lebih tinggi dari viewport, lalu gulir sampai paling bawah.
  const scrollInfo = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    window.scrollTo(0, root.scrollHeight);
    return {
      scrollHeight: root.scrollHeight,
      innerHeight: window.innerHeight,
      scrollY: window.scrollY,
    };
  });
  expect(scrollInfo.scrollHeight).toBeGreaterThan(scrollInfo.innerHeight);
  expect(scrollInfo.scrollY).toBeGreaterThan(0);

  await expectFullBackdrop(page, 'light');
  await page.getByRole('button', { name: 'Ganti tema' }).click();
  await expectFullBackdrop(page, 'dark');

  // Cek juga layar POS (kembali ke mode terang).
  await page.getByRole('button', { name: 'Ganti tema' }).click();
  await pairMockDevice(page);
  await expectFullBackdrop(page, 'light');
});
