// CORE_IAM-002: hierarki peran buka kunci PIN (unit, tanpa DB).
import { describe, expect, it } from 'vitest';

import { canActOn, isOwnerRole } from './role-hierarchy.js';
import type { RoleGrants } from './role-hierarchy.js';

const MANAGER_PERMS = ['iam.pin.unlock', 'pos.order.create', 'pos.payment.cash', 'shift.open'];
const owner: RoleGrants = { code: 'owner', isSystem: true, permissions: MANAGER_PERMS };
const manager: RoleGrants = { code: 'manager', isSystem: true, permissions: MANAGER_PERMS };
const kasir: RoleGrants = {
  code: 'kasir',
  isSystem: true,
  permissions: ['pos.order.create', 'pos.payment.cash', 'shift.open'],
};
const supervisor: RoleGrants = {
  code: 'supervisor',
  isSystem: false,
  permissions: ['iam.pin.unlock', 'pos.order.create'],
};

describe('canActOn (hierarki peran)', () => {
  it('Manager → Owner ditolak walau izinnya sama (Owner hanya dikelola Owner)', () => {
    expect(canActOn(manager, [owner])).toEqual({
      ok: false,
      ownerOnly: true,
      missingPermissions: [],
    });
  });

  it('Owner → siapa pun boleh, termasuk Owner lain dan izin di luar miliknya', () => {
    const narrowOwner = { ...owner, permissions: [] };
    for (const t of [owner, manager, kasir, supervisor])
      expect(canActOn(narrowOwner, [t])).toEqual({ ok: true });
  });

  it('Manager → Kasir / Manager (setara) / peran kustom ⊆ → boleh; target tanpa penugasan → boleh', () => {
    for (const t of [[kasir], [manager], [supervisor], []])
      expect(canActOn(manager, t).ok).toBe(true);
  });

  it('peran kustom: izin target di luar izin pelaku → ditolak dengan daftar izin yang kurang', () => {
    expect(canActOn(supervisor, [kasir])).toEqual({
      ok: false,
      ownerOnly: false,
      missingPermissions: ['pos.payment.cash', 'shift.open'],
    });
    expect(canActOn(supervisor, [manager]).ok).toBe(false);
  });

  it('gabungan semua penugasan target: Kasir di outlet ini tetapi Owner di semua outlet → ditolak', () => {
    expect(canActOn(manager, [kasir, owner])).toMatchObject({ ok: false, ownerOnly: true });
    const keuangan = { code: 'keuangan', isSystem: false, permissions: ['report.sales.view'] };
    expect(canActOn(manager, [kasir, keuangan])).toEqual({
      ok: false,
      ownerOnly: false,
      missingPermissions: ['report.sales.view'],
    });
  });

  it('kode `owner` pada peran non-sistem bukan Owner', () => {
    expect(isOwnerRole({ code: 'owner', isSystem: false })).toBe(false);
    expect(isOwnerRole(owner)).toBe(true);
  });
});
