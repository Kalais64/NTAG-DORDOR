// CORE_IAM-002 AC5 (bagian migrasi): tenant lama (izin E1 `sinceVersion` 1, `defaults_version` 1, `pos.payment.cash`
// Kasir sudah dicabut operator) → migrasi 0017–0019 mengisi buku dari izin yang pernah diterapkan, termasuk yang
// dicabut; sync berikutnya hanya menambah izin baru registry (`iam.pin.unlock`, ...) dan tidak mengembalikan yang dicabut.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestDatabase } from '@seduhin/infra-postgres/testing';
import type { TestDatabase } from '@seduhin/infra-postgres/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { syncSystemRoles } from '../src/modules/core-iam/index.js';
import { permissionRegistry } from '../src/permission-registry.js';
import { runMigrations } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { testPool } from './support.js';

const DRIZZLE = fileURLToPath(new URL('../drizzle', import.meta.url));
const LAST_BEFORE = 16; // 0016: migrasi terakhir sebelum CORE_IAM-002

/** Salinan folder migrasi sampai idx `last` (journal dipotong). */
function migrationsUpTo(last: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mig-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const file = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= last);
  writeFileSync(file, JSON.stringify(journal));
  return dir;
}

const OLD_MATRIX: Record<string, string[]> = {
  owner: ['shift.open', 'pos.order.create', 'pos.payment.cash'],
  manager: ['shift.open', 'pos.order.create', 'pos.payment.cash'],
  kasir: ['shift.open', 'pos.order.create'], // pos.payment.cash dicabut operator sebelum migrasi
  barista: [],
  pelayan: ['pos.order.create'],
};

let db: TestDatabase;
let admin: pg.Client;
let pool: pg.Pool;
const A = uuidv7();
const B = uuidv7();

async function rows(q: string, params: unknown[] = []): Promise<string[]> {
  const r = await admin.query<{ x: string }>(q, params);
  return r.rows.map((x) => x.x);
}
const book = (tenant: string) =>
  rows(
    `select r.code || ':' || g.permission as x from iam.role_default_grant g
       join iam.role r on r.id = g.role_id where g.tenant_id = $1 order by 1`,
    [tenant],
  );
const granted = (tenant: string) =>
  rows(
    `select r.code || ':' || p.permission as x from iam.role_permission p
       join iam.role r on r.id = p.role_id where p.tenant_id = $1 order by 1`,
    [tenant],
  );

beforeAll(async () => {
  db = await startTestDatabase();
  const dir = migrationsUpTo(LAST_BEFORE);
  const mig = testPool(db.url('migrator'), 1);
  try {
    await migrate(drizzle({ client: mig }), { migrationsFolder: dir });
  } finally {
    await mig.end();
    rmSync(dir, { recursive: true, force: true });
  }
  admin = await db.connect('admin');
  // A: sudah pernah sync versi 1; B: peran sistem belum pernah sync (defaults_version 0).
  for (const [tenant, version] of [
    [A, 1],
    [B, 0],
  ] as const) {
    await admin.query(
      `insert into platform.tenant (id, code, name, status) values ($1, $2, $2, 'active')`,
      [tenant, tenant === A ? 'LAMA' : 'BARU'],
    );
    for (const [code, perms] of Object.entries(OLD_MATRIX)) {
      const roleId = uuidv7();
      await admin.query(
        `insert into iam.role (id, tenant_id, code, name, is_system, defaults_version) values ($1, $2, $3, $3, true, $4)`,
        [roleId, tenant, code, version],
      );
      for (const p of version === 1 ? perms : [])
        await admin.query(
          `insert into iam.role_permission (id, tenant_id, role_id, permission) values ($1, $2, $3, $4)`,
          [uuidv7(), tenant, roleId, p],
        );
    }
  }
  await runMigrations(db.url('migrator'));
  pool = testPool(db.url('app'), 2);
});
afterAll(async () => {
  await pool.end();
  await db.stop();
});

describe('default-roles.migration (CORE_IAM-002 AC5)', () => {
  it('buku diisi dari izin lama yang pernah diterapkan (termasuk dicabut); kolom defaults_version hilang', async () => {
    expect(await book(A)).toEqual([
      'kasir:pos.order.create',
      'kasir:pos.payment.cash',
      'kasir:shift.open',
      'manager:pos.order.create',
      'manager:pos.payment.cash',
      'manager:shift.open',
      'owner:pos.order.create',
      'owner:pos.payment.cash',
      'owner:shift.open',
      'pelayan:pos.order.create',
    ]);
    expect(await book(B)).toEqual([]);
    expect(
      await rows(
        `select column_name as x from information_schema.columns
          where table_schema = 'iam' and table_name = 'role' and column_name = 'defaults_version'`,
      ),
    ).toEqual([]);
    expect(
      await rows(`select policyname as x from pg_policies where policyname like '%backfill_0018'`),
    ).toEqual([]);
  });

  it('sync 2×: izin baru registry (iam.* Owner & Manager, catalog.manage, shift.settings.manage, iam.outlet.manage & pos.settings.manage Owner) ditambah sekali, pos.payment.cash Kasir tetap tercabut', async () => {
    const tenantDb = new TenantDb(drizzle({ client: pool }));
    const before = await granted(A);
    for (let i = 0; i < 2; i++)
      await tenantDb.withTenant(forSeed(A), (tx) => syncSystemRoles(tx, permissionRegistry()));
    expect(await book(A)).toHaveLength(21);
    const added = (await granted(A)).filter((x) => !before.includes(x));
    expect(added).toEqual([
      'manager:catalog.manage', // CORE_CATALOG-002
      'manager:iam.outlet.settings.view',
      'manager:iam.pin.unlock',
      'manager:iam.staff.manage', // CORE_IAM-007
      'owner:catalog.manage', // CORE_CATALOG-002
      'owner:iam.outlet.manage',
      'owner:iam.outlet.settings.view',
      'owner:iam.pin.unlock',
      'owner:iam.staff.manage', // CORE_IAM-007
      'owner:pos.settings.manage', // CORE_POS-005
      'owner:shift.settings.manage',
    ]);
    expect(await granted(A)).not.toContain('kasir:pos.payment.cash');
  });
});
