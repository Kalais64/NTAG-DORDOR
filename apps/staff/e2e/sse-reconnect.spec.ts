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
