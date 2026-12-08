import { expect, test, type Page } from '@playwright/test';

import type { MockControl } from '../mocks/browser';
import { loginPin, pairMockDevice } from './helpers';

// PLATFORM-008 AC5 (dengan MSW, Chromium + WebKit): server stream mati > 10 dtk → indikator "Realtime terputus";
// `ShiftOpened` yang terbit selama putus disusul lewat `?since=` (dibuktikan oleh kursor sambungan berikutnya).
const dropStreams = (page: Page, downMs: number) =>
  page.evaluate((ms) => {
    (window as unknown as { __seduhinMock: MockControl }).__seduhinMock.dropStreams(ms);
  }, downMs);

test('server mati lalu hidup → indikator, sambung ulang dengan since, event tidak terlewat', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const since: (string | null)[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith('/stream')) since.push(u.searchParams.get('since'));
  });
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await expect.poll(() => since).toEqual([null]);

  await dropStreams(page, 11_000);
  await page.getByRole('button', { name: 'Buka Shift' }).click();
  const status = page.getByRole('status').filter({ hasText: 'SEDUHIN POS' });
  await expect(status).toContainText('REALTIME TERPUTUS', { timeout: 15_000 });
  await expect(status).not.toContainText('REALTIME TERPUTUS', { timeout: 30_000 });
  expect(since.slice(1).every((s) => s === '0')).toBe(true);

  // Sambungan berikutnya membawa seq `ShiftOpened` (1) yang diterima lewat catch-up.
  await dropStreams(page, 0);
  await expect.poll(() => since.at(-1), { timeout: 10_000 }).toBe('1');
});

// AC5 bagian kedua: iPad menangguhkan tab latar. Saat tab kembali terlihat, klien tidak menunggu sisa backoff
// (≥8 dtk setelah 4 kegagalan beruntun, 1→2→4→8→16 dtk) tetapi langsung menyambung dengan `since`.
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('tab disembunyikan lalu ditampilkan → sambung ulang segera dengan since, titik status ikut', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const since: (string | null)[] = [];
  let failed = 0;
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith('/stream')) since.push(u.searchParams.get('since'));
  });
  page.on('requestfailed', (r) => {
    if (new URL(r.url()).pathname.endsWith('/stream')) failed += 1;
  });
  await pairMockDevice(page);
  await loginPin(page, 'Sari', '111111');
  await expect.poll(() => since).toEqual([null]);
  const status = page.getByRole('status').filter({ hasText: 'SEDUHIN POS' });
  const dot = page.locator('header [data-net]');
  await expect(dot).toHaveAttribute('data-net', 'ok');

  await dropStreams(page, 120_000);
  await setVisibility(page, 'hidden');
  await page.getByRole('button', { name: 'Buka Shift' }).click(); // `ShiftOpened` (seq 1) terbit saat stream putus
  await expect(status).toContainText('REALTIME TERPUTUS', { timeout: 20_000 });
  await expect(dot).toHaveAttribute('data-net', 'degraded');
  await expect.poll(() => failed, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);

  const before = since.length;
  await dropStreams(page, 0); // server hidup lagi; klien masih menunggu backoff ≥8 dtk
  await setVisibility(page, 'visible');
  await expect.poll(() => since.length, { timeout: 3_000 }).toBeGreaterThan(before);
  await expect(status).not.toContainText('REALTIME TERPUTUS', { timeout: 3_000 });
  await expect(dot).toHaveAttribute('data-net', 'ok');
  expect(since.slice(1).every((s) => s === '0')).toBe(true);

  // Event yang terbit selama tersembunyi diterima lewat catch-up: sambungan berikutnya membawa seq 1.
  await dropStreams(page, 0);
  await expect.poll(() => since.at(-1), { timeout: 10_000 }).toBe('1');
});
