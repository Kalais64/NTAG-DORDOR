// Seed test CORE_IAM-001 = seed E1 bagian 1 resmi (`seedE1` tanpa ekstensi): satu sumber untuk tenant, outlet,
// peran & izin (`defaultRoles` lewat `syncSystemRoles`), staf ber-PIN, dan perangkat. Katalog/pajak/shift
// (bagian 2) diisi test yang membutuhkannya.
import { drizzle } from 'drizzle-orm/node-postgres';

import type { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { seedE1 } from '../src/seed/e1.js';
import type { Harness } from './support.js';

/** Tenant + platform_setting (role migrator) + data tenant (role app lewat withTenant(forSeed())). */
export async function seedIam(h: Harness, tenantDb: TenantDb): Promise<void> {
  const migrator = await h.db.connect('migrator');
  try {
    await seedE1({ migrator: drizzle({ client: migrator }), tenantDb });
  } finally {
    await migrator.end();
  }
}
