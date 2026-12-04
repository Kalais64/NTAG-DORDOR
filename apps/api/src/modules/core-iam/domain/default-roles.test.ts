import { E1_PIN_LOGIN_SARI } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import { defaultRoles, defaultsVersionOf, withModulePermissions } from './default-roles.js';

const matrix = (roles = defaultRoles) =>
  Object.fromEntries(
    roles.map((r) => [
      r.code,
      [r.manualDiscountLimitBp, r.permissions.map((p) => p.permission).sort()],
    ]),
  );

describe('defaultRoles (BR-01-6, E1-seed §Peran & izin)', () => {
  it('lima peran sistem dengan izin E1 dan batas diskon', () => {
    expect(matrix()).toEqual({
      owner: [10000, ['pos.order.create', 'pos.payment.cash', 'shift.open']],
      manager: [10000, ['pos.order.create', 'pos.payment.cash', 'shift.open']],
      kasir: [0, ['pos.order.create', 'pos.payment.cash', 'shift.open']],
      barista: [0, []],
      pelayan: [0, ['pos.order.create']],
    });
    expect(defaultsVersionOf(defaultRoles)).toBe(1);
  });

  it('izin kasir sama dengan fixture login FE (E1_PIN_LOGIN_SARI)', () => {
    const kasir = defaultRoles.find((r) => r.code === 'kasir');
    expect(kasir?.permissions.map((p) => p.permission).sort()).toEqual(
      [...E1_PIN_LOGIN_SARI.user.permissions].sort(),
    );
  });

  it('izin modul opsional ditambahkan ke peran tujuan tanpa mengubah sumber', () => {
    const merged = withModulePermissions(defaultRoles, [
      { module: 'MOD_CRM', grants: [{ role: 'kasir', permission: 'crm.redeem', sinceVersion: 2 }] },
    ]);
    expect(merged.find((r) => r.code === 'kasir')?.permissions.at(-1)).toEqual({
      permission: 'crm.redeem',
      sinceVersion: 2,
    });
    expect(defaultsVersionOf(merged)).toBe(2);
    expect(defaultRoles.find((r) => r.code === 'kasir')?.permissions).toHaveLength(3);
  });
});
