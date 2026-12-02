/**
 * Suite responsif prototipe: setiap halaman/tab × viewport × browser (Chromium Android, WebKit iOS).
 * Pemeriksaan (a)–(f) di checks.ts. Semua temuan dicatat lewat expect.soft agar satu run memuat
 * semua masalah, ditulis ke <UI_OUT>/findings/*.json, dan screenshot ke <UI_OUT>/<proyek>/.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { auditLayout, DEFAULT_AUDIT } from './checks.ts';
import type { Finding } from './checks.ts';
import { outDir } from './env.ts';

interface PageState {
  id: string;
  url: string;
  /** Aksi menuju state ini setelah halaman dimuat. */
  open?: (page: Page) => Promise<void>;
}

/** Klik tombol navigasi yang terlihat: toolbar atas (>680px) atau dock bawah (≤680px). */
async function goTab(page: Page, tab: string): Promise<void> {
  const nav = page.locator(`[data-nav-view="${tab}"]:visible, [data-tab="${tab}"]:visible`).first();
  await nav.click();
  await expect(page.locator('#phoneShell')).toHaveAttribute('data-view', tab);
}

async function goPosTab(page: Page, tab: string): Promise<void> {
  await page.locator(`[data-pos-tab="${tab}"]`).click();
  await expect(page.locator(`[data-pos-tab="${tab}"]`)).toHaveAttribute('aria-selected', 'true');
}

const STATES: PageState[] = [
  { id: 'index-home', url: '/index.html' },
  { id: 'index-menu', url: '/index.html', open: (p) => goTab(p, 'menu') },
  { id: 'index-bag-empty', url: '/index.html', open: (p) => goTab(p, 'bag') },
  {
    id: 'index-bag-filled',
    url: '/index.html',
    open: async (p) => {
      await goTab(p, 'menu');
      const add = p.locator('#screenMenu .notched-add-btn:visible');
      await add.nth(0).click();
      await add.nth(1).click();
      await goTab(p, 'bag');
    },
  },
  { id: 'index-orders', url: '/index.html', open: (p) => goTab(p, 'orders') },
  { id: 'index-me', url: '/index.html', open: (p) => goTab(p, 'me') },
  { id: 'pos-kanban', url: '/pos.html' },
  { id: 'pos-cashier', url: '/pos.html', open: (p) => goPosTab(p, 'cashier') },
  { id: 'pos-stock', url: '/pos.html', open: (p) => goPosTab(p, 'stock') },
  { id: 'pos-sales', url: '/pos.html', open: (p) => goPosTab(p, 'sales') },
];

/** Screenshot segmen untuk wadah scroll internal (shell aplikasi tidak memakai scroll dokumen). */
async function scrollSegments(page: Page, file: (i: number) => string): Promise<number> {
  const handle = await page.evaluateHandle(() => {
    let best: HTMLElement | null = null;
    let bestExtra = 80;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      if (el.closest('[aria-hidden="true"]')) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue;
      const extra = el.scrollHeight - el.clientHeight;
      if (extra > bestExtra && el.getBoundingClientRect().height > 200) {
        best = el;
        bestExtra = extra;
      }
    }
    return best;
  });
  const el = handle.asElement();
  if (!el) return 0;
  let i = 0;
  for (; i < 6; i++) {
    const moved = await el.evaluate(
      (node, step) => {
        const before = node.scrollTop;
        node.scrollTop = before + node.clientHeight * 0.85 * step;
        return step === 0 || node.scrollTop !== before;
      },
      i === 0 ? 0 : 1,
    );
    if (!moved) break;
    await page.waitForTimeout(250);
    await page.screenshot({ path: file(i + 1), animations: 'disabled' });
  }
  await el.evaluate((node) => {
    node.scrollTop = 0;
  });
  return i;
}

for (const state of STATES) {
  test(`responsif: ${state.id}`, async ({ page }, info) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console: ${msg.text().slice(0, 160)}`);
    });
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message.slice(0, 160)}`));

    await page.goto(state.url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(600);
    if (state.open) await state.open(page);
    await page.waitForTimeout(900); // transisi layar 340ms + carousel

    const findings: Finding[] = await page.evaluate(auditLayout, DEFAULT_AUDIT);
    for (const msg of consoleErrors) {
      findings.push({
        check: 'f-console',
        severity: msg.startsWith('pageerror') ? 'Major' : 'Minor',
        selector: '(console)',
        detail: msg,
        count: 1,
      });
    }

    const project = info.project.name;
    const shotDir = path.join(outDir, project);
    await mkdir(shotDir, { recursive: true });
    const shot = path.join(shotDir, `${state.id}.png`);
    await page.screenshot({ path: shot, fullPage: true, animations: 'disabled' });
    const segments = await scrollSegments(page, (i) =>
      path.join(shotDir, `${state.id}-scroll-${String(i)}.png`),
    );

    await mkdir(path.join(outDir, 'findings'), { recursive: true });
    await writeFile(
      path.join(outDir, 'findings', `${project}__${state.id}.json`),
      JSON.stringify({ project, state: state.id, screenshot: shot, segments, findings }, null, 2),
    );

    for (const check of [
      'a-hscroll',
      'b-text-overflow',
      'c-wrap',
      'd-title-words',
      'e-touch',
      'f-console',
      'g-crowded',
    ]) {
      const hits = findings.filter((f) => f.check === check);
      expect
        .soft(
          hits.map((f) => `${f.severity} ${f.selector}: ${f.detail} (x${String(f.count)})`),
          `${check} @ ${project}`,
        )
        .toEqual([]);
    }
  });
}
