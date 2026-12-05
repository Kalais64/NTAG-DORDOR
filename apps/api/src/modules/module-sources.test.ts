// Pagar sumber modul (drill E3, keputusan supervisor 2026-12-05):
// QA-E3-04 — SQL mentah / pgSchema di modules/<x> hanya merujuk schema Postgres milik <x> (ARCHITECTURE §2:
//   tanpa join ke tabel modul lain; laporan lewat view `reporting.*`). Import internal sudah dijaga depcruise.
// QA-E3-02 (sisi API) — body hanya lewat `ZodBody(<…>RequestSchema)` dari kontrak (skema itu di-walk di
//   packages/contracts: tanpa kunci tenant/outlet, strict); tenant/outlet tidak dibaca dari query/param/header.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DIR = fileURLToPath(new URL('./', import.meta.url));
const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const files = readdirSync(DIR, { recursive: true, encoding: 'utf8' })
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => f.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(f) && f.includes('/'))
  .map((f) => ({
    path: f,
    module: f.split('/')[0] ?? '',
    text: stripComments(readFileSync(DIR + f, 'utf8')),
  }));

/** Schema Postgres per modul = deklarasi `pgSchema('<nama>')` di modul itu. */
const owners = new Map<string, Set<string>>();
for (const f of files)
  for (const [, schema = ''] of f.text.matchAll(/\bpgSchema\(\s*['"]([\w]+)['"]\s*\)/g))
    owners.set(schema, (owners.get(schema) ?? new Set()).add(f.module));

/** Teks SQL: template `sql\`…\`` (tanpa `${…}`), `sql.raw('…')`, `.execute('…')` / `.query('…')`. */
function sqlTexts(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bsql\s*`((?:[^`\\]|\\.)*)`/g))
    out.push((m[1] ?? '').replace(/\$\{[^}]*\}/g, ' '));
  for (const m of text.matchAll(
    /(?:\bsql\.raw|\.execute|\.query)\s*\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
  ))
    out.push(m[2] ?? '');
  return out;
}
/** Identitas berkualifikasi schema (`shift.shift`, `"shift"."shift"`) → nama schema. */
const qualifiers = (sqlText: string) =>
  [...sqlText.matchAll(/(?<![\w."])"?([A-Za-z_]\w*)"?\s*\.\s*"?[A-Za-z_]/g)].map((m) => m[1]);

describe('SQL modul hanya ke schema miliknya (QA-E3-04)', () => {
  it('setiap schema dideklarasikan tepat satu modul', () => {
    expect(owners.size).toBeGreaterThanOrEqual(5); // iam, catalog, pos, shift, device: cegah lulus kosong
    const shared = [...owners]
      .filter(([, m]) => m.size > 1)
      .map(([s, m]) => `${s}: ${[...m].join(', ')}`);
    expect(shared).toEqual([]);
  });

  it('SQL mentah tidak merujuk schema modul lain', () => {
    const scanned = files.flatMap((f) => sqlTexts(f.text));
    expect(scanned.length).toBeGreaterThan(10); // pemindai benar-benar menemukan SQL
    const offenders = files.flatMap((f) =>
      sqlTexts(f.text).flatMap((s) =>
        qualifiers(s)
          .filter((q) => q !== undefined && owners.has(q) && !owners.get(q)?.has(f.module))
          .map((q) => `${f.path} → ${String(q)}`),
      ),
    );
    expect(offenders).toEqual([]);
  });
});

describe('input request tanpa konteks tenant (QA-E3-02, sisi API)', () => {
  it('@Body hanya lewat ZodBody(<…>RequestSchema)', () => {
    const schemas = files.flatMap((f) =>
      [...f.text.matchAll(/new\s+ZodBody\(\s*([\w.]+)/g)].map((m) => m[1] ?? ''),
    );
    expect(schemas.length).toBeGreaterThanOrEqual(3); // pin, shift, order: cegah lulus kosong
    expect(schemas.filter((s) => !/^\w+RequestSchema$/.test(s))).toEqual([]);
    const rawBody = files.filter((f) => /@Body\(\s*(\)|['"])/.test(f.text)).map((f) => f.path);
    expect(rawBody).toEqual([]);
  });

  it('tenant/outlet tidak dibaca dari query, param, header, atau field body', () => {
    const offenders = files
      .filter(
        (f) =>
          /@(Query|Param|Headers|Body)\(\s*['"][^'"]*(tenant|outlet|\btid\b|\boid\b)/i.test(
            f.text,
          ) || /\b(body|req|request|dto)\??\.(tenant|outlet)_?id\b/i.test(f.text),
      )
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});
