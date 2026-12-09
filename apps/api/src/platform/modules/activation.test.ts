// PLATFORM-010: aturan dependensi aktivasi (BR-01-3, murni) + pagar satu penulis `platform.outlet_module`.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { EDGES, MODULES } from '@seduhin/contracts';
import type { ModuleEdge } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { dependencyRejection } from './activation.js';

const qrNeedsKds: ModuleEdge = { from: 'MOD_TABLE_QR', to: 'MOD_KDS', kind: 'requires' };
const fixture = { modules: MODULES, edges: [...EDGES, qrNeedsKds] };
const prod = { modules: MODULES, edges: EDGES };

describe('dependencyRejection (BR-01-3)', () => {
  it('matrix produksi: KDS/QR hanya butuh modul inti → selalu boleh', () => {
    expect(dependencyRejection(prod, 'MOD_KDS', true, new Set())).toBeNull();
    expect(dependencyRejection(prod, 'MOD_TABLE_QR', true, new Set())).toBeNull();
    expect(dependencyRejection(prod, 'MOD_KDS', false, new Set(['MOD_TABLE_QR']))).toBeNull();
  });

  it('fixture QR requires KDS: aktifkan QR butuh KDS aktif; nonaktifkan KDS ditolak selama QR aktif', () => {
    expect(dependencyRejection(fixture, 'MOD_TABLE_QR', true, new Set())).toBe(
      'MODULE_DEPENDENCY_MISSING',
    );
    expect(dependencyRejection(fixture, 'MOD_TABLE_QR', true, new Set(['MOD_KDS']))).toBeNull();
    expect(dependencyRejection(fixture, 'MOD_KDS', false, new Set(['MOD_TABLE_QR']))).toBe(
      'MODULE_HAS_DEPENDENTS',
    );
    expect(dependencyRejection(fixture, 'MOD_KDS', false, new Set(['MOD_KDS']))).toBeNull();
    expect(dependencyRejection(fixture, 'MOD_TABLE_QR', false, new Set(['MOD_KDS']))).toBeNull();
  });
});

describe('penulis outlet_module (PLATFORM-009/010)', () => {
  const SRC = fileURLToPath(new URL('../../', import.meta.url));
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(f))
    .map((f) => ({ path: f.replaceAll('\\', '/'), text: readFileSync(SRC + f, 'utf8') }));
  const WRITE =
    /\.(insert|update|delete)\(\s*outletModule\b|\b(insert\s+into|update|delete\s+from)\s+"?platform"?\s*\.\s*"?outlet_module\b/i;

  it('insert/update outletModule hanya di platform/modules/activation.ts', () => {
    const writers = files.filter((f) => WRITE.test(f.text)).map((f) => f.path);
    expect(writers).toEqual(['platform/modules/activation.ts']);
  });
});
