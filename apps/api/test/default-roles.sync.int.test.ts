// PLATFORM-004 AC6 (bagian 2) → CORE_IAM-002 AC5 (default-roles.sync): syncSystemRoles hanya menambah izin bawaan
// yang belum pernah tercatat di buku `iam.role_default_grant`, tidak mengembalikan yang dicabut.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildPermissionRegistry, syncSystemRoles } from '../src/modules/core-iam/index.js';
import { MODULE_DEFAULT_PERMISSIONS, permissionRegistry } from '../src/permission-registry.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, B, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;

const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(A.tenant), fn);
const asB = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(B.tenant), fn);

async function perms(tenant: string, role: string): Promise<string[]> {
  const { rows } = await admin.query<{ permission: string }>(
    `select p.permission from iam.role_permission p join iam.role r on r.id = p.role_id
      where r.tenant_id = $1 and r.code = $2 order by 1`,
    [tenant, role],
  );
  return rows.map((r) => r.permission);
}

async function count(sqlText: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(sqlText, params);
  return rows[0]?.n ?? -1;
}
const systemRoles = (tenant: string) =>
  count(`select count(*)::int as n from iam.role where tenant_id = $1 and is_system`, [tenant]);
/** Baris buku milik peran sistem (baris fixture harness memakai peran non-sistem `r1`). */
const bookRows = (tenant: string) =>
  count(
    `select count(*)::int as n from iam.role_default_grant g join iam.role r on r.id = g.role_id
      where g.tenant_id = $1 and r.is_system`,
    [tenant],
  );

const revoke = (role: string, permission: string) =>
  asA((tx) =>
    tx.execute(sql`delete from iam.role_permission p using iam.role r
                    where r.id = p.role_id and r.code = ${role} and p.permission = ${permission}`),
  );

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('default-roles.sync (PLATFORM-004 AC6, CORE_IAM-002 AC5)', () => {
  it('izin dicabut operator tidak kembali; izin baru registry ditambah sekali; tanpa duplikat', async () => {
    await asA((tx) => syncSystemRoles(tx, permissionRegistry()));
    expect(await perms(A.tenant, 'kasir')).toEqual([
      'pos.order.create',
      'pos.payment.cash',
      'shift.open',
    ]);
    expect(await perms(A.tenant, 'manager')).toContain('iam.pin.unlock');
    const before = await bookRows(A.tenant);
    expect(before).toBe(21); // owner 10, manager 7, kasir 3, pelayan 1 (CORE_POS-005: +pos.settings.manage; CORE_IAM-007: +iam.staff.manage; CORE_CATALOG-002: +catalog.manage Owner & Manager)

    // Operator mencabut pos.payment.cash dari Kasir dan iam.pin.unlock dari Manager (CLI teraudit, disimulasikan).
    await revoke('kasir', 'pos.payment.cash');
    await revoke('manager', 'iam.pin.unlock');
    const v2 = buildPermissionRegistry([
      ...MODULE_DEFAULT_PERMISSIONS,
      { module: 'core-report', grants: [{ role: 'kasir', permission: 'report.x' }] },
    ]);
    await asA((tx) => syncSystemRoles(tx, v2));
    await asA((tx) => syncSystemRoles(tx, v2));

    expect(await perms(A.tenant, 'kasir')).toEqual(['pos.order.create', 'report.x', 'shift.open']);
    expect(await perms(A.tenant, 'manager')).not.toContain('iam.pin.unlock');
    expect(await bookRows(A.tenant)).toBe(before + 1);
    const { rows: dup } = await admin.query(
      `select role_id, permission from iam.role_permission where tenant_id = $1
        group by 1, 2 having count(*) > 1`,
      [A.tenant],
    );
    expect(dup).toEqual([]);
    expect(await systemRoles(A.tenant)).toBe(5);
    expect(await systemRoles(B.tenant)).toBe(0); // isolasi: tenant B tidak tersentuh
  });

  it('buku append-only & terisolasi: B tidak melihat buku A; app UPDATE/DELETE ditolak', async () => {
    const seen = await asB((tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from iam.role_default_grant where tenant_id = ${A.tenant}`,
      ),
    );
    expect(seen.rows[0]?.n).toBe(0);
    expect(
      await sqlState(
        asA((tx) => tx.execute(sql`update iam.role_default_grant set permission = 'x'`)),
      ),
    ).toBe('42501');
    expect(await sqlState(asA((tx) => tx.execute(sql`delete from iam.role_default_grant`)))).toBe(
      '42501',
    );
  });
});
