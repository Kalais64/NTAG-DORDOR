// Ringkasan Playwright ke GitHub step summary: angka lulus/gagal/flaky + daftar test flaky (lulus setelah retry).
// `retries: 1` di CI menyembunyikan flaky bila tidak ditampilkan; ringkasan ini membuatnya terlihat di halaman run.
// Pemakaian: node infra/ci/playwright-summary.mjs <results.json>  (reporter json Playwright)
// Menulis ke $GITHUB_STEP_SUMMARY bila ada, selain itu ke stdout. Tidak pernah menggagalkan job.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const file = process.argv[2];
const out = (text) =>
  process.env.GITHUB_STEP_SUMMARY
    ? appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
    : process.stdout.write(`${text}\n`);

if (!file || !existsSync(file)) {
  out(`### Playwright\n\nTidak ada hasil JSON (${file ?? '-'}); lihat log langkah Playwright.`);
  process.exit(0);
}

const report = JSON.parse(readFileSync(file, 'utf8'));
const { expected = 0, unexpected = 0, flaky = 0, skipped = 0, duration = 0 } = report.stats ?? {};
const flakyTests = [];
const failedTests = [];

const walk = (suite, trail) => {
  const path = suite.title ? [...trail, suite.title] : trail;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const cell = (v) => String(v).replaceAll('|', '\\|');
      const row = `| ${cell(test.projectName ?? '-')} | ${cell([...path, spec.title].join(' › '))} | ${cell(`${spec.file}:${spec.line}`)} |`;
      if (test.status === 'flaky') flakyTests.push(row);
      if (test.status === 'unexpected') failedTests.push(row);
    }
  }
  for (const child of suite.suites ?? []) walk(child, path);
};
for (const suite of report.suites ?? []) walk(suite, []);

const lines = [
  '### Playwright (Chromium + WebKit)',
  '',
  '| Lulus | Gagal | Flaky (lulus setelah retry) | Dilewati | Durasi |',
  '|---|---|---|---|---|',
  `| ${expected} | ${unexpected} | ${flaky} | ${skipped} | ${Math.round(duration / 1000)} dtk |`,
];
const table = (title, rows) => {
  if (rows.length === 0) return;
  lines.push('', `#### ${title}`, '', '| Proyek | Test | Lokasi |', '|---|---|---|', ...rows);
};
table('Flaky — perbaiki, jangan dibiarkan (trace di artifact playwright-report)', flakyTests);
table('Gagal', failedTests);
out(lines.join('\n'));
