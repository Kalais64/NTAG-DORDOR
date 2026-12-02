/**
 * Ringkas temuan suite responsif: `node sit/ui-responsive/summarize.ts [UI_OUT]`.
 * Mencetak jumlah per kategori/tingkat dan tabel markdown (halaman, viewport, masalah, tingkat,
 * selector, screenshot) yang dikelompokkan per (halaman, kategori, selector).
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface Finding {
  check: string;
  severity: 'Blocker' | 'Major' | 'Minor';
  selector: string;
  detail: string;
  count: number;
}
interface Result {
  project: string;
  state: string;
  screenshot: string;
  findings: Finding[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? process.env.UI_OUT ?? path.join(here, '.artifacts'));
const dir = path.join(outDir, 'findings');
const results: Result[] = [];
for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json')).sort()) {
  results.push(JSON.parse(await readFile(path.join(dir, f), 'utf8')) as Result);
}

const rank = { Blocker: 0, Major: 1, Minor: 2 } as const;
const perCheck = new Map<string, { Blocker: number; Major: number; Minor: number }>();
const groups = new Map<string, { r: Result; f: Finding; projects: Set<string> }>();
for (const r of results) {
  for (const f of r.findings) {
    const c = perCheck.get(f.check) ?? { Blocker: 0, Major: 0, Minor: 0 };
    c[f.severity] += f.count;
    perCheck.set(f.check, c);
    const key = `${r.state}|${f.check}|${f.selector}|${f.severity}`;
    const g = groups.get(key) ?? { r, f, projects: new Set<string>() };
    g.projects.add(r.project);
    groups.set(key, g);
  }
}

const lines: string[] = [];
lines.push(`Hasil: ${String(results.length)} kombinasi halaman×proyek`);
lines.push('| Kategori | Blocker | Major | Minor |', '|---|---|---|---|');
for (const [k, v] of [...perCheck].sort()) {
  lines.push(`| ${k} | ${String(v.Blocker)} | ${String(v.Major)} | ${String(v.Minor)} |`);
}
lines.push(
  '',
  '| Halaman | Viewport | Masalah | Tingkat | Selector | Screenshot |',
  '|---|---|---|---|---|---|',
);
const sorted = [...groups.values()].sort(
  (a, b) => rank[a.f.severity] - rank[b.f.severity] || b.projects.size - a.projects.size,
);
for (const g of sorted) {
  const vps = [...g.projects].sort().join(', ');
  lines.push(
    `| ${g.r.state} | ${vps} | ${g.f.check}: ${g.f.detail} | ${g.f.severity} | \`${g.f.selector}\` | ${g.r.project}/${g.r.state}.png |`,
  );
}
process.stdout.write(`${lines.join('\n')}\n`);
