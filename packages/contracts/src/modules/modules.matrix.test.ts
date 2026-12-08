import { describe, expect, it } from 'vitest';

import { EDGES, MODULES, MODULE_CODES, validateMatrix } from './index.js';
import type { ModuleEdge } from './index.js';

describe('Module Dependency Matrix (PLATFORM-009 AC1)', () => {
  it('matrix sesuai processes/README + ARCH §2: sah (DAG, inti tanpa tepi ke opsional)', () => {
    expect(validateMatrix(MODULES, EDGES)).toEqual([]);
    expect(
      MODULE_CODES.filter((c) => MODULES[c].kind === 'optional' && MODULES[c].available),
    ).toEqual(['MOD_TABLE_QR', 'MOD_KDS']);
    const has = (from: string, kind: string, to: string) =>
      EDGES.some((x) => x.from === from && x.kind === kind && x.to === to);
    expect(has('MOD_PROCUREMENT', 'requires', 'MOD_INVENTORY')).toBe(true);
    expect(has('MOD_ACCOUNTING', 'listens', 'MOD_PROCUREMENT')).toBe(true);
    expect(has('CORE_REPORT', 'reads_view', 'CORE_SHIFT')).toBe(true);
    expect(has('CORE_POS', 'core', 'CORE_SHIFT')).toBe(true);
    expect(has('CORE_SHIFT', 'core', 'CORE_POS')).toBe(false); // BR-03-13: lewat ShiftTenderPort
  });

  it('inti → opsional ditolak dengan pesan yang menyebut tepi', () => {
    const bad: ModuleEdge = { from: 'CORE_POS', to: 'MOD_KDS', kind: 'core' };
    expect(validateMatrix(MODULES, [...EDGES, bad])).toContain(
      'modul inti bertepi ke modul opsional: CORE_POS -[core]-> MOD_KDS',
    );
  });

  it('siklus MOD_KDS → MOD_TABLE_QR → MOD_KDS ditolak', () => {
    const cyc: ModuleEdge[] = [
      { from: 'MOD_KDS', to: 'MOD_TABLE_QR', kind: 'requires' },
      { from: 'MOD_TABLE_QR', to: 'MOD_KDS', kind: 'listens' },
    ];
    const errors = validateMatrix(MODULES, [...EDGES, ...cyc]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^siklus: /);
    expect(errors[0]).toContain('MOD_KDS -[requires]-> MOD_TABLE_QR');
    expect(errors[0]).toContain('MOD_TABLE_QR -[listens]-> MOD_KDS');
  });

  it('requires dari modul tersedia ke modul belum tersedia ditolak', () => {
    const bad: ModuleEdge = { from: 'MOD_KDS', to: 'MOD_INVENTORY', kind: 'requires' };
    expect(validateMatrix(MODULES, [...EDGES, bad])).toEqual([
      'requires ke modul belum tersedia: MOD_KDS -[requires]-> MOD_INVENTORY',
    ]);
  });
});
