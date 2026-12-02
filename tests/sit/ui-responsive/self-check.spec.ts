/**
 * Kontrol negatif/positif untuk detektor di checks.ts: halaman sintetis dengan masalah yang
 * diketahui HARUS memicu setiap kategori, dan halaman bersih TIDAK boleh memicu apa pun.
 * Menjaga agar suite tidak diam-diam "lulus" karena detektornya rusak.
 */
import { expect, test } from '@playwright/test';

import { auditLayout, DEFAULT_AUDIT } from './checks.ts';

const BROKEN = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>
  body { margin: 0; font: 16px/20px sans-serif; }
  .wide { width: 2000px; height: 10px; background: red; }
  .clip { width: 80px; overflow: hidden; white-space: nowrap; }
  .chip { display: inline-block; width: 40px; border-radius: 999px; }
  .cta { width: 60px; height: 60px; border-radius: 999px; }
  h2.title { width: 90px; font-size: 20px; line-height: 24px; }
  .tiny { width: 16px; height: 16px; padding: 0; }
  .navbar { display: flex; width: 100vw; }
  .navbar > a { flex: none; width: 60vw; margin-right: -20px; }
</style></head><body>
  <div class="wide"></div>
  <div class="clip"><span>Teks panjang sekali yang terpotong wadahnya</span></div>
  <span class="chip">NEW LAUNCH</span>
  <button class="cta">Lihat Seri Baru</button>
  <h2 class="title">Cheesecake Berrylicious Series</h2>
  <button class="tiny" aria-label="x"></button>
  <div class="navbar"><a href="#a">Satu</a><a href="#b">Dua</a></div>
</body></html>`;

const CLEAN = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>
  body { margin: 0; padding: 16px; font: 16px/20px sans-serif; }
  button { min-width: 48px; min-height: 48px; border-radius: 999px; padding: 0 16px; white-space: nowrap; }
</style></head><body><h1>Judul</h1><p>Paragraf biasa.</p><button>Pesan</button></body></html>`;

test('self-check: detektor memicu setiap kategori pada halaman rusak', async ({ page }) => {
  await page.setContent(BROKEN);
  const found = await page.evaluate(auditLayout, DEFAULT_AUDIT);
  const checks = new Set(found.map((f) => f.check));
  for (const c of [
    'a-hscroll',
    'b-text-overflow',
    'c-wrap',
    'd-title-words',
    'e-touch',
    'g-crowded',
  ] as const) {
    expect.soft(checks.has(c), `${c} harus terdeteksi: ${JSON.stringify(found)}`).toBe(true);
  }
});

test('self-check: halaman bersih tanpa temuan', async ({ page }) => {
  await page.setContent(CLEAN);
  expect(await page.evaluate(auditLayout, DEFAULT_AUDIT)).toEqual([]);
});

// Area sentuh diperluas ::after: sah bila benar-benar menang hit-test, gagal bila direbut tetangga
// atau terpotong overflow leluhur.
const HIT = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>
  body { margin: 0; padding: 60px; font: 16px/20px sans-serif; }
  .row { display: flex; gap: 40px; margin-bottom: 60px; }
  .x { position: relative; width: 26px; height: 26px; padding: 0; border-radius: 50%; }
  .x::after { content: ""; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px;
    transform: translate(-50%, -50%); }
  .cover { position: relative; z-index: 2; width: 40px; height: 40px; margin-left: -48px; }
  .clip { overflow: hidden; width: 30px; height: 30px; }
</style></head><body>
  <div class="row"><button class="x" id="ok" aria-label="ok"></button></div>
  <div class="row"><button class="x" id="covered" aria-label="covered"></button>
    <button class="cover" aria-label="tetangga"></button></div>
  <div class="row"><div class="clip"><button class="x" id="clipped" aria-label="clipped"></button></div></div>
</body></html>`;

test('self-check: area sentuh ::after dihitung lewat hit-test, bukan kotak', async ({ page }) => {
  await page.setContent(HIT);
  const touch = (await page.evaluate(auditLayout, DEFAULT_AUDIT)).filter(
    (f) => f.check === 'e-touch',
  );
  const sel = touch.map((f) => f.selector);
  expect(sel).not.toContain('button#ok');
  expect(sel).toContain('button#covered');
  expect(sel).toContain('button#clipped');
});
