// CORE_IAM-002: CLI operator `roles:sync --tenant-code` (ADR-002 Adendum 2) menerapkan izin bawaan registry yang belum
// pernah diterapkan ke tenant yang ada; satu audit `iam.role_defaults_synced` per tenant hanya bila ada baris baru.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { drizzle } from 'drizzle-orm/node-postgres';

import {
  buildPermissionRegistry,
  RoleDefaultsSyncAdapter,
  syncSystemRoles,
} from '../src/modules/core-iam/index.js';
import { MODULE_DEFAULT_PERMISSIONS, permissionRegistry } from '../src/permission-registry.js';
import { SyncTenantRoles, TenantCodeResolver } from '../src/platform/provisioning/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { cliDeps, makeTenant, rows } from './outlet-support.js';
import { runCommand } from './provisioning-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let kopc = '';
let kopd = '';
let kope = '';

/** Registry "rilis lama": tanpa izin core-iam (iam.pin.unlock belum ada). */
const OLD = buildPermissionRegistry(
  MODULE_DEFAULT_PERMISSIONS.filter((m) => m.module !== 'core-iam'),
);
const sync = (args: Record<string, string>) => runCommand(cliDeps(h), 'roles:sync', args);
const granted = (tenantId: string) =>
  rows<{ x: string }>(
    admin,
    `select r.code || ':' || p.permission as x from iam.role_permission p join iam.role r on r.id = p.role_id
      where p.tenant_id = $1 order by 1`,
    [tenantId],
  ).then((r) => r.map((x) => x.x));
const audits = (tenantId: string) =>
  rows(
    admin,
    `select actor_label, entity_type, entity_id, reason, after, result, outlet_id from platform.audit_log
      where tenant_id = $1 and action = 'iam.role_defaults_synced' order by occurred_at`,
    [tenantId],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  kopc = await makeTenant(admin, 'KOPC');
  kopd = await makeTenant(admin, 'KOPD');
  kope = await makeTenant(admin, 'KOPE');
  for (const t of [kopc, kopd, kope])
    await h.tenantDb.withTenant(forSeed(t), (tx) => syncSystemRoles(tx, OLD));
});
afterAll(async () => {
  await h.stop();
});

describe('cli roles:sync (CORE_IAM-002)', () => {
  it('menambah izin core-iam ke Owner & Manager sekali + satu audit; jalan kedua tanpa perubahan/audit', async () => {
    await h.tenantDb.withTenant(forSeed(kopc), (tx) =>
      tx.execute(sql`delete from iam.role_permission p using iam.role r
                      where r.id = p.role_id and r.code = 'kasir' and p.permission = 'pos.payment.cash'`),
    );
    const before = await granted(kopc);
    const first = await sync({ 'tenant-code': 'kopc', note: 'rilis CORE_IAM-002' });
    expect(first.exit).toBe(0);
    expect(first.result).toEqual({
      ok: true,
      added: [
        { role: 'owner', permission: 'iam.pin.unlock' },
        { role: 'owner', permission: 'iam.outlet.settings.view' },
        { role: 'owner', permission: 'iam.outlet.manage' },
        { role: 'owner', permission: 'iam.staff.manage' },
        { role: 'manager', permission: 'iam.pin.unlock' },
        { role: 'manager', permission: 'iam.outlet.settings.view' },
        { role: 'manager', permission: 'iam.staff.manage' },
      ],
    });
    expect((await granted(kopc)).filter((x) => !before.includes(x))).toEqual([
      'manager:iam.outlet.settings.view',
      'manager:iam.pin.unlock',
      'manager:iam.staff.manage',
      'owner:iam.outlet.manage',
      'owner:iam.outlet.settings.view',
      'owner:iam.pin.unlock',
      'owner:iam.staff.manage',
    ]);
    expect(await granted(kopc)).not.toContain('kasir:pos.payment.cash'); // dicabut tetap tercabut
    expect(await audits(kopc)).toEqual([
      {
        actor_label: 'platform-cli',
        entity_type: 'tenant',
        entity_id: kopc,
        reason: 'rilis CORE_IAM-002',
        after: { added: first.result?.added },
        result: 'ok',
        outlet_id: null,
      },
    ]);

    const second = await sync({ 'tenant-code': 'KOPC', note: 'ulang' });
    expect(second.result).toEqual({ ok: true, added: [] });
    expect(await audits(kopc)).toHaveLength(1);
  });

  it('isolasi tenant: KOPD tidak tersentuh sync KOPC', async () => {
    expect(await granted(kopd)).not.toContain('owner:iam.pin.unlock');
    expect(await audits(kopd)).toEqual([]);
  });

  it('kode tidak dikenal → NOT_FOUND exit 1; argumen kurang → exit 2 tanpa DB', async () => {
    const missing = await sync({ 'tenant-code': 'NOPE', note: 'x' });
    expect([missing.exit, missing.result]).toEqual([1, { ok: false, code: 'NOT_FOUND' }]);
    const usage = await sync({ 'tenant-code': 'KOPC' });
    expect(usage.exit).toBe(2);
    expect(await granted(kopd)).not.toContain('owner:iam.pin.unlock');
  });

  it('atomik: galat setelah sync + audit di transaksi yang sama → izin & audit ikut batal', async () => {
    const before = await granted(kope);
    const real = new RoleDefaultsSyncAdapter(permissionRegistry());
    const failing = new SyncTenantRoles(
      h.tenantDb,
      new TenantCodeResolver(drizzle({ client: h.appPool })),
      {
        async sync(tx, input) {
          const added = await real.sync(tx, input);
          expect(added).toHaveLength(7);
          throw new Error('gagal setelah audit');
        },
      },
    );
    await expect(failing.execute({ tenantCode: 'KOPE', note: 'uji atomik' })).rejects.toThrow(
      'gagal setelah audit',
    );
    expect(await granted(kope)).toEqual(before);
    expect(await audits(kope)).toEqual([]);
  });
});
