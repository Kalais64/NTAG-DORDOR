// CORE_IAM-007 AC2 staff.last-owner (BR-01-5): Rina menonaktifkan Yudi ‖ Yudi menurunkan Rina. Tepat satu sukses, yang
// lain 409 LAST_OWNER; tenant selalu punya ≥1 Owner aktif. Interleaving dipaksa: kunci `iam.owner-guard` dipegang koneksi
// admin sampai kedua request tertahan di kunci itu, lalu dilepas; plus putaran paralel bebas.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { I, Yudi, code, rina, startStaffHarness, yudi } from './staff-support.js';
import type { Res, StaffHarness } from './staff-support.js';

const ROUNDS = 10;
let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

/** Rina & Yudi kembali Owner aktif semua outlet. */
async function restore(): Promise<void> {
  await x.admin.query(`update iam."user" set status = 'active' where id = any($1)`, [
    [I.user.Rina, Yudi],
  ]);
  await x.admin.query(
    `update iam.user_outlet_role a set role_id = r.id from iam.role r
      where a.user_id = any($1) and r.tenant_id = a.tenant_id and r.code = 'owner' and r.is_system`,
    [[I.user.Rina, Yudi]],
  );
}
async function activeOwners(): Promise<number> {
  const { rows } = await x.admin.query<{ n: number }>(
    `select count(distinct u.id)::int as n from iam."user" u
       join iam.user_outlet_role a on a.user_id = u.id
       join iam.role r on r.id = a.role_id and r.code = 'owner' and r.is_system
      where u.tenant_id = $1 and u.status = 'active'`,
    [I.tenant.A],
  );
  return rows[0]?.n ?? 0;
}
async function waitAdvisory(n: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const { rows } = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and usename = 'app' and wait_event = 'advisory'`,
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    if (Date.now() - t0 > 10_000) throw new Error(`hanya ${String(rows[0]?.n)} tertahan`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const race = () =>
  Promise.all([
    x.call(rina, 'PATCH', `/iam/staff/${Yudi}`, { status: 'disabled' }),
    x.call(yudi, 'PATCH', `/iam/staff/${I.user.Rina}`, { roleCode: 'manager' }),
  ]);
const outcome = (rs: Res[]) =>
  rs.map((r) => (r.statusCode === 200 ? 200 : code(r).join(' '))).sort();

describe('staff.last-owner (AC2)', () => {
  it(`kedua request tertahan di owner-guard → satu 200, satu 409 LAST_OWNER (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await restore();
      const c = await x.h.db.connect('admin');
      let pending;
      try {
        await c.query(`select pg_advisory_lock(hashtextextended('iam.owner-guard:' || $1, 0))`, [
          I.tenant.A,
        ]);
        pending = race();
        await waitAdvisory(2);
      } finally {
        await c.query(`select pg_advisory_unlock_all()`);
        await c.end();
      }
      expect(outcome(await pending)).toEqual([200, '409 LAST_OWNER']);
      expect(await activeOwners()).toBe(1);
    }
  });

  it(`paralel bebas (${String(ROUNDS)}×): tepat satu 200, tenant tetap punya Owner aktif`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await restore();
      const rs = await race();
      // Yang kalah: 409 bila lolos sampai owner-guard; 401/403 bila Yudi sudah nonaktif saat AuthGuard/use case membaca.
      const codes = rs.map((r) => r.statusCode).sort();
      expect([
        [200, 401],
        [200, 403],
        [200, 409],
      ]).toContainEqual(codes);
      expect(await activeOwners()).toBe(1);
    }
  });
});
