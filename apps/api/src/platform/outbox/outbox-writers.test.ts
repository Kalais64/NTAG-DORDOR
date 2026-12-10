// AC4 PLATFORM-006 (pola MINT_ALLOWED): event outbox hanya ditulis lewat `outbox.add` di platform/outbox/.
// Tabel Drizzle `outboxEvent`, SQL mentah ke `outbox_event`, dan penanda bangun relay tidak dipakai di luar folder ini.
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
const outside = prodFiles.filter((f) => !f.path.startsWith('platform/outbox/'));
const offenders = (re: RegExp) => outside.filter((f) => re.test(f.text)).map((f) => f.path);

describe('penulis outbox (PLATFORM-006 AC4)', () => {
  it('pemindai menemukan penulis sah dan pemanggilnya (cegah lulus kosong)', () => {
    const writer = prodFiles.find((f) => f.path === 'platform/outbox/outbox.ts');
    expect(writer?.text).toMatch(/\.insert\(outboxEvent\)/);
    expect(offenders(/\boutbox\.add\(/).sort()).toEqual([
      'modules/core-catalog/application/catalog-version.ts', // CORE_CATALOG-003 CatalogChanged@1
      'modules/core-iam/application/create-outlet.ts',
      'modules/core-pos/application/create-cash-order.ts',
      'modules/core-pos/application/outlet-tax-settings.ts', // CORE_POS-005 TaxSettingsChanged
      'modules/core-shift/application/open-shift.ts',
      'platform/modules/activation.ts', // PLATFORM-010 OutletModuleEnabled/Disabled
      'platform/provisioning/provision-tenant.ts',
    ]);
  });

  it('tidak ada insert(outboxEvent) / import schema outbox di luar platform/outbox/', () => {
    expect(offenders(/\binsert\(\s*outboxEvent\b/)).toEqual([]);
    expect(offenders(/from\s+['"][^'"]*outbox\/schema(\.js)?['"]/)).toEqual([]);
  });

  it('tidak ada SQL mentah ke outbox_event / markWakeAfterCommit di luar platform/outbox/', () => {
    expect(offenders(/\boutbox_event\b/)).toEqual([]);
    expect(
      offenders(/\bmarkWakeAfterCommit\b/).filter((p) => p !== 'platform/tenancy/with-tenant.ts'),
    ).toEqual([]);
  });
});
