// Bukti pengecualian SEMPIT depcruise untuk seed (F1, disetujui orchestrator 2026-12-04): src/seed boleh mengimpor
// modules/<x>/infra/schema.ts saja; domain/, application/, api/ dan infra lain tetap ditolak. Menguji aturan di
// .dependency-cruiser.cjs secara langsung (path/pathNot regex), jadi pelonggaran aturan ikut membuat test ini merah.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

interface PathCond {
  path?: string | string[];
  pathNot?: string | string[];
}
interface Rule {
  name: string;
  from: PathCond;
  to: PathCond;
}

const cjs = createRequire(import.meta.url);
const configPath = fileURLToPath(new URL('../../../../.dependency-cruiser.cjs', import.meta.url));
const { forbidden } = cjs(configPath) as { forbidden: Rule[] };

const list = (v: string | string[] | undefined) => (v === undefined ? [] : [v].flat());
const matches = (c: PathCond, p: string) =>
  (list(c.path).length === 0 || list(c.path).some((r) => new RegExp(r).test(p))) &&
  !list(c.pathNot).some((r) => new RegExp(r).test(p));
/** Nama aturan (dari dua aturan batas modul) yang menolak import from → to. */
function violations(from: string, to: string): string[] {
  return forbidden
    .filter((r) => ['no-external-module-internals', 'seed-only-module-schema'].includes(r.name))
    .filter((r) => matches(r.from, from) && matches(r.to, to))
    .map((r) => r.name);
}

const SEED = 'apps/api/src/seed/e1-part2.ts';
const M = 'apps/api/src/modules';

describe('depcruise: batas impor seed → modul (F1)', () => {
  it('kedua aturan ada di konfigurasi (cegah lulus kosong)', () => {
    const names = forbidden.map((r) => r.name);
    expect(names).toContain('no-external-module-internals');
    expect(names).toContain('seed-only-module-schema');
  });

  it('seed → modules/<x>/infra/schema.ts diizinkan', () => {
    expect(violations(SEED, `${M}/core-catalog/infra/schema.ts`)).toEqual([]);
    expect(violations(SEED, `${M}/core-shift/infra/schema.ts`)).toEqual([]);
  });

  it('seed → facade modules/<x>/index.ts diizinkan', () => {
    expect(violations(SEED, `${M}/core-iam/index.ts`)).toEqual([]);
  });

  it.each([
    `${M}/core-iam/domain/default-roles.ts`,
    `${M}/core-iam/application/sync-system-roles.ts`,
    `${M}/core-pos/api/orders.controller.ts`,
    `${M}/core-iam/infra/tenant-defaults.adapter.ts`,
    `${M}/core-catalog/infra/schema.helpers.ts`,
  ])('seed → %s tetap ditolak', (to) => {
    expect(violations(SEED, to)).toEqual(['seed-only-module-schema']);
  });

  it('pengecualian tidak berlaku di luar seed (cli/platform → infra/schema.ts ditolak)', () => {
    for (const from of ['apps/api/src/cli.ts', 'apps/api/src/platform/provisioning/index.ts'])
      expect(violations(from, `${M}/core-catalog/infra/schema.ts`)).toEqual([
        'no-external-module-internals',
      ]);
  });
});
