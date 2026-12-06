// PLATFORM-011 AC4: satu penulis audit. Kode TS di luar platform/audit/ tidak boleh menulis platform.audit_log
// (drizzle `insert(auditLog)` maupun SQL mentah); fungsi sys_fn di drizzle/*.sql diuji di story masing-masing.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const prodFiles = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(f))
  .map((f) => ({
    path: f.replaceAll('\\', '/'),
    text: stripComments(readFileSync(SRC + f, 'utf8')),
  }));

const WRITE = /\.insert\s*\(\s*auditLog\b|\binsert\s+into\s+"?platform"?\s*\.\s*"?audit_log\b/i;
const WRITERS_ALLOWED = ['platform/audit/audit.ts'];

describe('penulis audit_log (PLATFORM-011)', () => {
  it('insert(auditLog) hanya di platform/audit/audit.ts', () => {
    const writers = prodFiles.filter((f) => WRITE.test(f.text)).map((f) => f.path);
    expect(writers).toContain('platform/audit/audit.ts'); // cegah lulus kosong
    expect(writers.filter((p) => !WRITERS_ALLOWED.includes(p))).toEqual([]);
  });

  it('pola menangkap penulis drizzle dan SQL mentah', () => {
    expect(WRITE.test('await tx.insert(auditLog).values({})')).toBe(true);
    expect(WRITE.test('tx.insert(\n  auditLog,\n)')).toBe(true);
    expect(WRITE.test('sql`INSERT INTO "platform"."audit_log" (id)`')).toBe(true);
    expect(WRITE.test('select * from platform.audit_log')).toBe(false);
  });
});
