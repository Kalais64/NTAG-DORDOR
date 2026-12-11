// CORE_IAM-002/007: hierarki peran (anti-eskalasi) untuk tindakan atas staf lain (unit, tanpa DB).
import { describe, expect, it } from 'vitest';

import { canActOn, isOwnerRole, systemRank } from './role-hierarchy.js';
import type { RoleGrants } from './role-hierarchy.js';

const MANAGER_PERMS = ['iam.pin.unlock', 'pos.order.create', 'pos.payment.cash', 'shift.open'];
const KASIR_PERMS = ['pos.order.create', 'pos.payment.cash', 'shift.open'];
const owner: RoleGrants = { code: 'owner', isSystem: true, permissions: MANAGER_PERMS };
const manager: RoleGrants = { code: 'manager', isSystem: true, permissions: MANAGER_PERMS };
const kasir: RoleGrants = { code: 'kasir', isSystem: true, permissions: KASIR_PERMS };
const barista: RoleGrants = { code: 'barista', isSystem: true, permissions: ['kds.ticket.bump'] };
const pelayan: RoleGrants = { code: 'pelayan', isSystem: true, permissions: [] };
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
      outranked: [],
      missingPermissions: [],
    });
  });

  it('Owner → siapa pun boleh, termasuk Owner lain dan izin di luar miliknya', () => {
    const narrowOwner = { ...owner, permissions: [] };
    for (const t of [owner, manager, kasir, supervisor])
      expect(canActOn(narrowOwner, [t])).toEqual({ ok: true });
  });

  it('peran sistem memakai pangkat: Manager → Kasir/Barista/Pelayan boleh walau izin target di luar miliknya', () => {
    for (const t of [kasir, barista, pelayan]) expect(canActOn(manager, [t])).toEqual({ ok: true });
  });

  it('peran sistem setara ditolak: Manager → Manager, Kasir → Kasir/Barista (izin sama tidak menolong)', () => {
    expect(canActOn(manager, [manager])).toEqual({
      ok: false,
      ownerOnly: false,
      outranked: ['manager'],
      missingPermissions: [],
    });
    expect(canActOn(kasir, [kasir])).toMatchObject({ ok: false, outranked: ['kasir'] });
    expect(canActOn(kasir, [barista])).toMatchObject({ ok: false, outranked: ['barista'] });
    expect(canActOn(kasir, [manager])).toMatchObject({ ok: false, outranked: ['manager'] });
  });

  it('Manager → peran kustom ⊆ izinnya boleh; target tanpa penugasan → boleh', () => {
    for (const t of [[supervisor], []]) expect(canActOn(manager, t)).toEqual({ ok: true });
  });

  it('peran kustom: izin target di luar izin pelaku → ditolak dengan daftar izin yang kurang', () => {
    expect(canActOn(supervisor, [kasir])).toEqual({
      ok: false,
      ownerOnly: false,
      outranked: [],
      missingPermissions: ['pos.payment.cash', 'shift.open'],
    });
    expect(canActOn(supervisor, [manager]).ok).toBe(false);
    expect(canActOn(supervisor, [owner])).toMatchObject({ ok: false, ownerOnly: true });
  });

  it('gabungan semua peran target (penugasan / lama+baru): satu yang gagal → ditolak', () => {
    expect(canActOn(manager, [kasir, owner])).toMatchObject({ ok: false, ownerOnly: true });
    expect(canActOn(manager, [kasir, manager])).toMatchObject({
      ok: false,
      outranked: ['manager'],
    });
    const keuangan = { code: 'keuangan', isSystem: false, permissions: ['report.sales.view'] };
    expect(canActOn(manager, [kasir, keuangan])).toEqual({
      ok: false,
      ownerOnly: false,
      outranked: [],
      missingPermissions: ['report.sales.view'],
    });
  });

  it('kode `owner` pada peran non-sistem bukan Owner dan tidak berpangkat', () => {
    const fake = { code: 'owner', isSystem: false, permissions: ['report.sales.view'] };
    expect(isOwnerRole(fake)).toBe(false);
    expect(isOwnerRole(owner)).toBe(true);
    expect(canActOn(fake, [kasir])).toMatchObject({ ok: false, ownerOnly: false });
    expect(canActOn(manager, [fake])).toMatchObject({
      ok: false,
      missingPermissions: ['report.sales.view'],
    });
  });

  it('pangkat: Owner 3, Manager 2, Kasir/Barista/Pelayan 1; peran sistem tak dikenal → galat invarian', () => {
    expect([owner, manager, kasir, barista, pelayan].map(systemRank)).toEqual([3, 2, 1, 1, 1]);
    expect(() => systemRank({ code: 'admin', isSystem: true })).toThrow(/Invarian/);
    expect(() => systemRank(supervisor)).toThrow(/Invarian/);
    expect(() => canActOn(manager, [{ code: 'admin', isSystem: true, permissions: [] }])).toThrow(
      /Invarian/,
    );
  });
});
