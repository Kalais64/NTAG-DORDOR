// PLATFORM-004 AC6 (bagian 2): syncSystemRoles hanya menambah izin bawaan versi baru, tidak mengembalikan yang dicabut.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  defaultRoles,
  syncSystemRoles,
  withModulePermissions,
} from '../src/modules/core-iam/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, B, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;

const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(A.tenant), fn);

async function perms(tenant: string, role: string): Promise<string[]> {
  const { rows } = await admin.query<{ permission: string }>(
    `select p.permission from iam.role_permission p join iam.role r on r.id = p.role_id
      where r.tenant_id = $1 and r.code = $2 order by 1`,
    [tenant, role],
  );
  return rows.map((r) => r.permission);
}

async function systemRoles(tenant: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from iam.role where tenant_id = $1 and is_system`,
    [tenant],
  );
  return rows[0]?.n ?? -1;
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('default-roles.sync (AC6)', () => {
  it('izin dicabut operator tidak kembali; izin X versi 2 ditambah sekali; defaults_version = 2', async () => {
    await asA((tx) => syncSystemRoles(tx));
    expect(await perms(A.tenant, 'kasir')).toEqual([
      'pos.order.create',
      'pos.payment.cash',
      'shift.open',
    ]);

    // Operator mencabut pos.payment.cash dari Kasir (CLI teraudit, disimulasikan).
    await asA((tx) =>
      tx.execute(sql`delete from iam.role_permission p using iam.role r
                      where r.id = p.role_id and r.code = 'kasir' and p.permission = 'pos.payment.cash'`),
    );
    const v2 = withModulePermissions(defaultRoles, [
      { module: 'TEST', grants: [{ role: 'kasir', permission: 'test.x', sinceVersion: 2 }] },
    ]);
    await asA((tx) => syncSystemRoles(tx, v2));
    await asA((tx) => syncSystemRoles(tx, v2));

    expect(await perms(A.tenant, 'kasir')).toEqual(['pos.order.create', 'shift.open', 'test.x']);
    const { rows } = await admin.query(
      `select distinct defaults_version from iam.role where tenant_id = $1 and is_system`,
      [A.tenant],
    );
    expect(rows).toEqual([{ defaults_version: 2 }]);
    const { rows: dup } = await admin.query(
      `select role_id, permission from iam.role_permission where tenant_id = $1
        group by 1, 2 having count(*) > 1`,
      [A.tenant],
    );
    expect(dup).toEqual([]);
    expect(await systemRoles(A.tenant)).toBe(5);
    expect(await systemRoles(B.tenant)).toBe(0); // isolasi: tenant B tidak tersentuh
  });
});
