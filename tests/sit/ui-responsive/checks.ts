/**
 * Audit tata letak yang dijalankan DI DALAM halaman (page.evaluate). Fungsi `auditLayout` harus
 * mandiri: semua helper didefinisikan di dalamnya karena Playwright menserialisasi fungsinya.
 *
 * Kategori:
 *  a-hscroll        scroll horizontal dokumen / elemen melewati tepi viewport tanpa wadah scroll
 *  b-text-overflow  teks keluar dari kotaknya sendiri atau terpotong oleh leluhur overflow:hidden
 *  c-wrap           chip/tombol membungkus lebih dari N baris; tombol pil terlipat menjadi bulat
 *  d-title-words    judul patah per kata (≥3 baris, ≥ separuh baris berisi 1 kata) / kata terbelah;
 *                   Major bila ≥4 baris atau ≥3 baris 1 kata dari judul ≥4 kata, selainnya Minor
 *  e-touch          area sentuh < 44×44 px (Minor), < 24×24 px (Major, WCAG 2.5.8 AA). Kotak elemen
 *                   yang kecil diuji ulang dengan elementFromPoint (grid 5×5 di bujursegi pusat);
 *                   perluasan lewat ::before/::after/label dihitung hanya bila menang hit-test
 *  f-console        console.error / pageerror (diisi oleh spec, bukan fungsi ini)
 *  g-crowded        bar navigasi: anak bertumpuk (Major); bar terbungkus >1 baris, atau bar ≥80% vw
 *                   dengan isi >92% / jarak antar-anak <6px (Minor)
 */
export type Check =
  | 'a-hscroll'
  | 'b-text-overflow'
  | 'c-wrap'
  | 'd-title-words'
  | 'e-touch'
  | 'f-console'
  | 'g-crowded';
export type Severity = 'Blocker' | 'Major' | 'Minor';

export interface Finding {
  check: Check;
  severity: Severity;
  selector: string;
  detail: string;
  /** Jumlah elemen dengan selector sama yang kena masalah yang sama. */
  count: number;
}

export interface AuditOptions {
  /** Maks baris untuk chip/pill/badge/tab/tombol berteks pendek. */
  chipMaxLines: number;
  /** Maks baris untuk tombol berteks panjang. */
  buttonMaxLines: number;
  minTouch: number;
  hardMinTouch: number;
}

export const DEFAULT_AUDIT: AuditOptions = {
  chipMaxLines: 1,
  buttonMaxLines: 2,
  minTouch: 44,
  hardMinTouch: 24,
};

export function auditLayout(opts: AuditOptions): Finding[] {
  const out = new Map<string, Finding>();
  const vw = document.documentElement.clientWidth;
  const TOL = 1.5;

  const add = (
    check: Check,
    severity: Severity,
    el: Element | null,
    sel: string,
    detail: string,
  ) => {
    const selector = el ? describe(el) : sel;
    const key = `${check}|${selector}|${severity}`;
    const prev = out.get(key);
    if (prev) prev.count += 1;
    else out.set(key, { check, severity, selector, detail, count: 1 });
  };

  function describe(el: Element): string {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const cls = Array.from(el.classList)
      .filter((c) => !/^is-|^has-|active|selected/.test(c))
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('');
    const anchor = el.parentElement?.closest('[id]');
    const prefix = anchor && anchor !== document.body ? `#${anchor.id} ` : '';
    return `${prefix}${tag}${cls}`;
  }

  function shown(el: Element): boolean {
    if (el.closest('[aria-hidden="true"], [hidden], template, svg, script, style')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const he = el as HTMLElement;
    if (typeof he.checkVisibility === 'function') {
      return he.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  }

  function ownTextNodes(el: Element): Text[] {
    return Array.from(el.childNodes).filter(
      (n): n is Text => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
    );
  }

  function allTextNodes(el: Element): Text[] {
    const res: Text[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      if (t.data.trim() === '') continue;
      const parent = t.parentElement;
      if (!parent || parent.closest('[aria-hidden="true"], svg')) continue;
      if (getComputedStyle(parent).display === 'none') continue;
      res.push(t);
    }
    return res;
  }

  function textRects(node: Text): DOMRect[] {
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
  }

  function union(rects: DOMRect[]): { l: number; r: number; t: number; b: number } | null {
    if (rects.length === 0) return null;
    return {
      l: Math.min(...rects.map((r) => r.left)),
      r: Math.max(...rects.map((r) => r.right)),
      t: Math.min(...rects.map((r) => r.top)),
      b: Math.max(...rects.map((r) => r.bottom)),
    };
  }

  /** Jumlah baris visual satu text node (dikelompokkan dari posisi vertikal rect-nya). */
  function lineCount(node: Text): number {
    const mids: number[] = [];
    for (const r of textRects(node)) {
      const mid = (r.top + r.bottom) / 2;
      if (!mids.some((m) => Math.abs(m - mid) < r.height / 2)) mids.push(mid);
    }
    return mids.length;
  }

  function isScrollContainer(cs: CSSStyleDeclaration, axis: 'x' | 'y'): boolean {
    const v = axis === 'x' ? cs.overflowX : cs.overflowY;
    return v === 'auto' || v === 'scroll';
  }
  function clips(cs: CSSStyleDeclaration, axis: 'x' | 'y'): boolean {
    const v = axis === 'x' ? cs.overflowX : cs.overflowY;
    return v === 'hidden' || v === 'clip';
  }

  const els = Array.from(document.body.querySelectorAll('*')).filter(shown);

  // (a) scroll horizontal dokumen
  const se = document.scrollingElement ?? document.documentElement;
  if (se.scrollWidth > se.clientWidth + TOL) {
    add(
      'a-hscroll',
      'Major',
      null,
      'html',
      `scrollWidth ${String(se.scrollWidth)} > clientWidth ${String(se.clientWidth)}`,
    );
  }
  // (a) elemen melewati tepi viewport tanpa wadah scroll/clip di antaranya (dilaporkan yang terluar)
  const spill = new Set<Element>();
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.right <= vw + TOL && r.left >= -TOL) continue;
    if (getComputedStyle(el).position === 'fixed' && r.right < 0) continue;
    let contained = false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (isScrollContainer(cs, 'x') || clips(cs, 'x')) {
        contained = true;
        break;
      }
    }
    if (contained) continue;
    if (el.parentElement && spill.has(el.parentElement)) {
      spill.add(el);
      continue;
    }
    spill.add(el);
    add(
      'a-hscroll',
      'Major',
      el,
      '',
      `melewati viewport: left ${r.left.toFixed(0)} right ${r.right.toFixed(0)} (vw ${String(vw)})`,
    );
  }

  // (b) teks keluar dari kotaknya / terpotong leluhur overflow hidden
  for (const el of els) {
    const nodes = ownTextNodes(el);
    if (nodes.length === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis') continue;
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') continue;
    const tr = union(nodes.flatMap(textRects));
    if (!tr) continue;
    const er = el.getBoundingClientRect();
    if (cs.display !== 'inline' && (tr.r > er.right + 2 || tr.l < er.left - 2)) {
      add(
        'b-text-overflow',
        'Major',
        el,
        '',
        `teks ${(tr.r - tr.l).toFixed(0)}px > kotak ${er.width.toFixed(0)}px`,
      );
      continue;
    }
    for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
      const acs = getComputedStyle(a);
      const ar = a.getBoundingClientRect();
      const stopX = isScrollContainer(acs, 'x');
      const stopY = isScrollContainer(acs, 'y');
      if (!stopX && clips(acs, 'x') && (tr.r > ar.right + TOL || tr.l < ar.left - TOL)) {
        add('b-text-overflow', 'Major', el, '', `terpotong horizontal oleh ${describe(a)}`);
        break;
      }
      if (!stopY && clips(acs, 'y') && (tr.b > ar.bottom + TOL || tr.t < ar.top - TOL)) {
        add('b-text-overflow', 'Major', el, '', `terpotong vertikal oleh ${describe(a)}`);
        break;
      }
      if (stopX || stopY) break;
    }
  }

  // (c) chip/tombol membungkus > N baris, pil terlipat menjadi bulat
  const chipRe = /chip|pill|badge|tag|kicker|eyebrow|label|price/i;
  const btnSel =
    'button, a[href], [role="button"], [role="tab"], [role="radio"], [class*="btn"], [class*="cta"]';
  for (const el of els) {
    const cls = typeof el.className === 'string' ? el.className : '';
    const isChip = chipRe.test(cls);
    const isBtn = el.matches(btnSel);
    if (!isChip && !isBtn) continue;
    const nodes = allTextNodes(el);
    if (nodes.length === 0 || nodes.length > 3) continue;
    const text = ((el as HTMLElement).innerText || el.textContent || '')
      .trim()
      .replace(/\s+/g, ' ');
    if (text.length === 0 || text.length > 48) continue;
    const r = el.getBoundingClientRect();
    if (isBtn && !isChip && r.height > 120) continue; // tombol berbentuk kartu
    const lines = Math.max(...nodes.map(lineCount));
    const limit =
      isChip || el.matches('[role="tab"], [role="radio"]') || text.length <= 20
        ? opts.chipMaxLines
        : opts.buttonMaxLines;
    if (lines > limit) {
      add(
        'c-wrap',
        'Major',
        el,
        '',
        `"${text.slice(0, 30)}" ${String(lines)} baris (maks ${String(limit)})`,
      );
    }
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const pill = radius >= Math.min(r.width, r.height) / 2 - 1;
    if (pill && text.length >= 6 && r.width / r.height < 1.25 && lines > 1) {
      add(
        'c-wrap',
        'Major',
        el,
        '',
        `pil terlipat jadi bulat ${r.width.toFixed(0)}×${r.height.toFixed(0)} "${text.slice(0, 24)}"`,
      );
    }
  }

  // (d) judul patah per kata / kata terbelah
  const titleSel = 'h1, h2, h3, h4, [class*="title"], [class*="headline"], [class*="heading"]';
  for (const el of els) {
    if (!el.matches(titleSel)) continue;
    const nodes = allTextNodes(el);
    const words: { top: number; rects: number }[] = [];
    for (const n of nodes) {
      const s = n.data;
      for (const m of s.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5);
        const first = rects[0];
        if (!first) continue;
        const lineTops = new Set(rects.map((r) => Math.round(r.top / 4)));
        words.push({ top: first.top, rects: lineTops.size });
      }
    }
    if (words.length < 2) continue;
    const text = el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40);
    const split = words.filter((w) => w.rects > 1).length;
    if (split > 0) {
      add('d-title-words', 'Major', el, '', `"${text}" ${String(split)} kata terbelah antar baris`);
      continue;
    }
    const lines: number[] = [];
    const tops: number[] = [];
    for (const w of words) {
      const i = tops.findIndex((t) => Math.abs(t - w.top) < 4);
      if (i === -1) {
        tops.push(w.top);
        lines.push(1);
      } else lines[i] = (lines[i] ?? 0) + 1;
    }
    const single = lines.filter((c) => c === 1).length;
    if (lines.length >= 3 && single >= 2 && single / lines.length >= 0.5) {
      // 3 kata di 3 baris masih wajar di ponsel sempit (Minor); ≥4 baris/≥3 baris 1 kata dari ≥4 kata = Major.
      const severe = lines.length >= 4 || (words.length >= 4 && single >= 3);
      add(
        'd-title-words',
        severe ? 'Major' : 'Minor',
        el,
        '',
        `"${text}" ${String(lines.length)} baris, ${String(single)} baris 1 kata`,
      );
    }
  }

  // (g) bar navigasi sesak: hanya wadah flex/grid berarah baris (header, nav, tablist, *toolbar, *dock)
  const barToken = /(^|-)(toolbar|navbar|dock|nav-tabs)$/;
  for (const bar of els) {
    const named = Array.from(bar.classList).some((c) => barToken.test(c));
    if (!bar.matches('header, nav, [role="tablist"]') && !named) continue;
    if (bar.matches('button, a')) continue;
    const bcs = getComputedStyle(bar);
    if (!/flex|grid/.test(bcs.display) || bcs.flexDirection.startsWith('column')) continue;
    const br = bar.getBoundingClientRect();
    if (br.height > window.innerHeight / 2) continue;
    const kids = Array.from(bar.children)
      .filter((k) => els.includes(k) && getComputedStyle(k).position !== 'absolute')
      .map((k) => ({ k, r: k.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 2)
      .sort((x, y) => x.r.left - y.r.left);
    if (kids.length < 2) continue;
    const inner = br.width - parseFloat(bcs.paddingLeft) - parseFloat(bcs.paddingRight);
    const tops: number[] = [];
    for (const { r } of kids) {
      if (!tops.some((t) => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
    }
    let minGap = Infinity;
    for (let i = 1; i < kids.length; i++) {
      const prev = kids[i - 1];
      const cur = kids[i];
      const sameRow = prev && cur && Math.abs(prev.r.top - cur.r.top) < cur.r.height / 2;
      if (prev && cur && sameRow) minGap = Math.min(minGap, cur.r.left - prev.r.right);
    }
    const fill = kids.reduce((sum, { r }) => sum + r.width, 0) / inner;
    // Anak selebar sama (flex: 1) = tata letak terbagi rata yang disengaja, bukan sesak.
    const evenSplit = kids.every(({ r }) => Math.abs(r.width - (kids[0]?.r.width ?? 0)) < 2);
    const segmented = evenSplit || bar.matches('[role="tablist"], [class*="segment"]');
    const wide = br.width / vw >= 0.8;
    const info = `lebar bar ${((br.width / vw) * 100).toFixed(0)}% vw, isi ${(fill * 100).toFixed(0)}%, jarak min ${Number.isFinite(minGap) ? minGap.toFixed(0) : '-'}px`;
    if (minGap < -TOL) add('g-crowded', 'Major', bar, '', `anak bar bertumpuk (${info})`);
    else if (tops.length > 1) {
      add('g-crowded', 'Minor', bar, '', `bar terbungkus ${String(tops.length)} baris (${info})`);
    } else if (!segmented && wide && (minGap < 6 || fill > 0.92)) {
      add('g-crowded', 'Minor', bar, '', `bar sesak (${info})`);
    }
  }

  // Hit-test area sentuh: bujursegi side×side di pusat elemen, grid 5×5 titik; SEMUA titik harus
  // mengenai elemen (atau turunannya / label miliknya). Titik yang direbut tetangga, terpotong
  // overflow leluhur, atau di luar viewport = gagal. Posisi scroll dikembalikan setelah audit.
  const savedScroll: [Element, number, number][] = [];
  for (const node of Array.from(document.querySelectorAll('*'))) {
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      savedScroll.push([node, node.scrollTop, node.scrollLeft]);
    }
  }
  const winX = window.scrollX;
  const winY = window.scrollY;
  function restoreScroll(): void {
    for (const node of Array.from(document.querySelectorAll('*'))) {
      if (node.scrollTop !== 0) node.scrollTop = 0;
      if (node.scrollLeft !== 0) node.scrollLeft = 0;
    }
    for (const [node, top, left] of savedScroll) {
      node.scrollTop = top;
      node.scrollLeft = left;
    }
    window.scrollTo(winX, winY);
  }
  function owns(el: Element, hit: Element | null): boolean {
    if (!hit) return false;
    if (el === hit || el.contains(hit)) return true;
    const labels = (el as HTMLInputElement).labels;
    return labels ? Array.from(labels).some((l) => l === hit || l.contains(hit)) : false;
  }
  function hitSquare(el: Element, side: number): { ok: boolean; why: string } {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const half = side / 2 - 0.5;
    for (const fx of [-1, -0.5, 0, 0.5, 1]) {
      for (const fy of [-1, -0.5, 0, 0.5, 1]) {
        const x = cx + fx * half;
        const y = cy + fy * half;
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
          return { ok: false, why: 'di luar viewport' };
        }
        const hit = document.elementFromPoint(x, y);
        if (!owns(el, hit)) {
          const at = `(${String(fx)},${String(fy)})`;
          return { ok: false, why: `titik ${at} kena ${hit ? describe(hit) : 'kosong'}` };
        }
      }
    }
    return { ok: true, why: '' };
  }

  // (e) target sentuh
  const touchSel =
    'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"]';
  for (const el of els) {
    if (!el.matches(touchSel)) continue;
    if (getComputedStyle(el).pointerEvents === 'none') continue;
    if (
      el.matches('a') &&
      el.parentElement?.matches('p, li') &&
      el.parentElement.childNodes.length > 1
    )
      continue;
    const r = el.getBoundingClientRect();
    const size = `${r.width.toFixed(0)}×${r.height.toFixed(0)}`;
    const boxHard = r.width < opts.hardMinTouch || r.height < opts.hardMinTouch;
    const boxSoft = r.width < opts.minTouch || r.height < opts.minTouch;
    if (!boxSoft) continue;
    // Kotak kecil: ukur area sentuh nyata (mis. diperluas lewat ::after) dengan hit-test.
    const hard = boxHard ? hitSquare(el, opts.hardMinTouch) : { ok: true, why: '' };
    const soft = hard.ok ? hitSquare(el, opts.minTouch) : hard;
    if (!hard.ok) {
      const min = String(opts.hardMinTouch);
      add('e-touch', 'Major', el, '', `kotak ${size}, area sentuh < ${min}px: ${hard.why}`);
    } else if (!soft.ok) {
      const min = String(opts.minTouch);
      add('e-touch', 'Minor', el, '', `kotak ${size}, area sentuh < ${min}px: ${soft.why}`);
    }
  }
  restoreScroll();

  return Array.from(out.values());
}
