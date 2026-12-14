import { PERMISSION } from '@seduhin/contracts';
import { E1_PIN_LOGIN_SARI } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import { MODULE_DEFAULT_PERMISSIONS, permissionRegistry } from './permission-registry.js';

const matrix = () => {
  const out: Record<string, string[]> = {};
  for (const g of permissionRegistry()) (out[g.role] ??= []).push(g.permission);
  for (const v of Object.values(out)) v.sort();
  return out;
};

// Dipindah dari core-iam/domain/default-roles.test.ts (CORE_IAM-002): matriks sekarang gabungan registry semua modul.
describe('registry izin bawaan (BR-01-6, E1-seed §Peran & izin, CORE_IAM-002)', () => {
  it('matriks E1 + iam.pin.unlock, iam.outlet.settings.view, iam.staff.manage & catalog.manage Owner/Manager + shift.settings.manage, iam.outlet.manage & pos.settings.manage Owner; Barista tanpa izin', () => {
    expect(matrix()).toEqual({
      owner: [
        'catalog.manage',
        'iam.outlet.manage',
        'iam.outlet.settings.view',
        'iam.pin.unlock',
        'iam.staff.manage',
        'pos.order.create',
        'pos.payment.cash',
        'pos.settings.manage',
        'shift.open',
        'shift.settings.manage',
      ],
      manager: [
        'catalog.manage',
        'iam.outlet.settings.view',
        'iam.pin.unlock',
        'iam.staff.manage',
        'pos.order.create',
        'pos.payment.cash',
        'shift.open',
      ],
      kasir: ['pos.order.create', 'pos.payment.cash', 'shift.open'],
      pelayan: ['pos.order.create'],
    });
  });

  it('izin kasir sama dengan fixture login FE (E1_PIN_LOGIN_SARI)', () => {
    expect(matrix().kasir).toEqual([...E1_PIN_LOGIN_SARI.user.permissions].sort());
  });

  it('setiap izin terdaftar di kontrak PERMISSION; setiap kode kontrak punya pemegang bawaan', () => {
    const registered = new Set(permissionRegistry().map((g) => g.permission));
    expect([...registered].sort()).toEqual(Object.values(PERMISSION).sort());
  });

  it('invarian: Owner memegang setiap izin terdaftar (pemulihan akses selalu lewat Owner)', () => {
    const all = [...new Set(permissionRegistry().map((g) => g.permission))].sort();
    expect(matrix().owner).toEqual(all);
  });

  it('satu entri per modul', () => {
    const mods = MODULE_DEFAULT_PERMISSIONS.map((m) => m.module);
    expect(new Set(mods).size).toBe(mods.length);
  });
});
