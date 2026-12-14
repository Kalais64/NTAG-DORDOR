// CORE_IAM-007 AC1 (staff.create), AC2 (staff.escalation: tambah + daftar), AC4 (staff.tenant-isolation: daftar + tambah).
// HTTP lengkap (Fastify inject, Postgres asli role app + RLS), token backoffice asli. Seed: E1 bagian 1 + fixture
// Mila (Manager SNP), Budi (kasir SNP+KMG), Yudi (Owner kedua).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  I,
  andi,
  auditsOf,
  code,
  kasir,
  list as listOf,
  mila,
  rina,
  staffOf,
  startStaffHarness,
} from './staff-support.js';
import type { StaffHarness, Who } from './staff-support.js';

let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

const list = (who: Who) => listOf(x, who);

describe('staff.create (AC1)', () => {
  it('Owner menambah kasir ber-PIN → 201, muncul di /pos/staff, bisa login PIN, audit tanpa PIN/hash', async () => {
    const res = await x.call(rina, 'POST', '/iam/staff', kasir('Tono', [I.outlet.A_SNP], '482915'));
    expect(res.statusCode).toBe(201);
    const tono = staffOf(res);
    expect(tono).toMatchObject({
      displayName: 'Tono',
      roleCode: 'kasir',
      outlets: [I.outlet.A_SNP],
      status: 'active',
      hasPin: true,
      pinStatus: 'normal',
      hasAccount: false,
    });
    expect(await x.posStaff()).toContain('Tono');
    expect((await x.pinLogin(tono.id, '482915')).statusCode).toBe(200);
    const [a] = (await auditsOf(x, 'iam.staff.create')).filter((r) => r.entity_id === tono.id);
    expect(a).toMatchObject({ tenant_id: I.tenant.A, actor_user_id: I.user.Rina });
    expect(a?.after).toEqual({
      displayName: 'Tono',
      roleCode: 'kasir',
      outlets: [I.outlet.A_SNP],
      pinSet: true,
    });
    expect(JSON.stringify(a)).not.toMatch(/482915|argon2/);
  });

  it('PIN lemah → 422 PIN_WEAK; nama staf aktif (tanpa beda huruf) → 409 NAME_TAKEN', async () => {
    for (const pin of ['111111', '123456', '654321'])
      expect(
        code(await x.call(rina, 'POST', '/iam/staff', kasir('Lemah', undefined, pin))),
      ).toEqual([422, 'PIN_WEAK']);
    for (const name of ['sari', ' SARI '])
      expect(code(await x.call(rina, 'POST', '/iam/staff', kasir(name)))).toEqual([
        409,
        'NAME_TAKEN',
      ]);
    expect(
      code(await x.call(rina, 'POST', '/iam/staff', { ...kasir('X'), tenantId: I.tenant.B })),
    ).toEqual([400, 'VALIDATION']);
  });

  it('dua tambah paralel bernama sama → satu 201, satu 409', async () => {
    const res = await Promise.all(
      [1, 2].map(() => x.call(rina, 'POST', '/iam/staff', kasir('Kembar'))),
    );
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });
});

describe('staff.escalation (AC2)', () => {
  it('Manager SNP: kasir SNP 201; manager, KMG, SNP+KMG, all → 403', async () => {
    expect((await x.call(mila, 'POST', '/iam/staff', kasir('Wati'))).statusCode).toBe(201);
    for (const body of [
      { ...kasir('Wati2'), roleCode: 'manager' },
      kasir('Wati3', [I.outlet.A_KMG]),
      kasir('Wati4', [I.outlet.A_SNP, I.outlet.A_KMG]),
      kasir('Wati5', 'all'),
    ])
      expect(code(await x.call(mila, 'POST', '/iam/staff', body))).toEqual([403, 'FORBIDDEN']);
  });

  it('daftar Manager SNP: staf beririsan SNP (termasuk semua outlet), tanpa staf KMG saja; kasir tanpa izin → 403', async () => {
    const names = (await list(mila)).map((s) => s.displayName);
    expect(names).toEqual(expect.arrayContaining(['Sari', 'Bima', 'Rina', 'Budi']));
    expect(names).not.toContain('Joko');
    const sari = { tenant: I.tenant.A, user: I.user.Sari };
    expect(code(await x.call(sari, 'GET', '/iam/staff'))).toEqual([403, 'FORBIDDEN']);
  });
});

describe('staff.tenant-isolation (AC4)', () => {
  it('daftar A tanpa staf B dan sebaliknya; outlet B di POST → 422 OUTLET_NOT_FOUND', async () => {
    const ids = (await list(rina)).map((s) => s.id);
    expect(ids).toContain(I.user.Sari);
    expect(ids).not.toEqual(expect.arrayContaining([I.userB.Dewi]));
    expect(ids.some((id) => id === I.userB.Dewi || id === I.userB.Andi)).toBe(false);
    expect(
      code(await x.call(rina, 'POST', '/iam/staff', kasir('Lintas', [I.outlet.B_SNP]))),
    ).toEqual([422, 'OUTLET_NOT_FOUND']);
    const bIds = (await list(andi)).map((s) => s.id);
    expect(bIds.sort()).toEqual([I.userB.Andi, I.userB.Dewi].sort());
  });
});
