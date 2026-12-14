import { describe, expect, it } from 'vitest';

import {
  CORE_IAM_DEFAULT_PERMISSIONS,
  PermissionRegistryError,
  buildPermissionRegistry,
  defaultRoles,
  grantTo,
} from './default-roles.js';
import type { ModuleDefaultPermissions } from './default-roles.js';

// Matriks izin E1 lengkap (gabungan semua modul) diuji di src/permission-registry.test.ts.
describe('defaultRoles (BR-01-6)', () => {
  it('lima peran sistem dengan batas diskon', () => {
    expect(defaultRoles.map((r) => [r.code, r.manualDiscountLimitBp])).toEqual([
      ['owner', 10000],
      ['manager', 10000],
      ['kasir', 0],
      ['barista', 0],
      ['pelayan', 0],
    ]);
  });

  it('core-iam hanya mendaftarkan izin iam.*', () => {
    expect(CORE_IAM_DEFAULT_PERMISSIONS.grants.every((g) => g.permission.startsWith('iam.'))).toBe(
      true,
    );
  });
});

describe('buildPermissionRegistry (CORE_IAM-002 AC5 default-roles.registry)', () => {
  const shift: ModuleDefaultPermissions = {
    module: 'core-shift',
    grants: grantTo('shift.open', 'owner', 'kasir'),
  };

  it('menggabungkan izin semua modul tanpa mengubah sumber', () => {
    const reg = buildPermissionRegistry([CORE_IAM_DEFAULT_PERMISSIONS, shift]);
    expect(reg).toEqual([
      { role: 'owner', permission: 'iam.pin.unlock' },
      { role: 'manager', permission: 'iam.pin.unlock' },
      { role: 'owner', permission: 'iam.outlet.settings.view' },
      { role: 'manager', permission: 'iam.outlet.settings.view' },
      { role: 'owner', permission: 'iam.outlet.manage' },
      { role: 'owner', permission: 'iam.staff.manage' },
      { role: 'manager', permission: 'iam.staff.manage' },
      { role: 'owner', permission: 'shift.open' },
      { role: 'kasir', permission: 'shift.open' },
    ]);
    expect(shift.grants).toHaveLength(2);
  });

  it.each<[string, ModuleDefaultPermissions[]]>([
    [
      'prefiks asing (core-shift mendaftarkan pos.x)',
      [{ module: 'core-shift', grants: grantTo('pos.x', 'kasir') }],
    ],
    [
      'pasangan ganda dalam modul',
      [{ module: 'core-pos', grants: grantTo('pos.x', 'kasir', 'kasir') }],
    ],
    ['modul terdaftar dua kali', [shift, shift]],
    ['kode izin tidak sah', [{ module: 'core-pos', grants: grantTo('pos.X-y', 'kasir') }]],
    [
      'prefiks mirip (posx.a bukan pos.*)',
      [{ module: 'core-pos', grants: grantTo('posx.a', 'kasir') }],
    ],
    [
      'peran asing',
      [{ module: 'core-pos', grants: [{ role: 'admin' as 'kasir', permission: 'pos.x' }] }],
    ],
  ])('%s → PermissionRegistryError', (_, modules) => {
    expect(() => buildPermissionRegistry(modules)).toThrow(PermissionRegistryError);
  });
});
