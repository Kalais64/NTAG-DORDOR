import { and, eq, sql } from 'drizzle-orm';

import { uuidv7 } from '../../../platform/db/uuidv7.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { defaultRoles, defaultsVersionOf } from '../domain/default-roles.js';
import type { DefaultRole } from '../domain/default-roles.js';
import { role, rolePermission } from '../infra/schema.js';

const currentTenant = sql<string>`platform.current_tenant_id()`;

/**
 * Sinkron peran sistem tenant konteks (dipakai provisioning dan seed E1). Idempoten: membuat peran yang belum
 * ada, lalu hanya MENAMBAH izin dengan `sinceVersion > role.defaults_version` dan menaikkan versinya.
 * Tidak pernah menghapus; izin yang sengaja dicabut tidak dikembalikan.
 */
export async function syncSystemRoles(
  tx: Tx,
  roles: readonly DefaultRole[] = defaultRoles,
): Promise<void> {
  const target = defaultsVersionOf(roles);
  for (const r of roles) {
    await tx
      .insert(role)
      .values({
        id: uuidv7(),
        tenantId: currentTenant,
        code: r.code,
        name: r.name,
        isSystem: true,
        manualDiscountLimitBp: r.manualDiscountLimitBp,
        defaultsVersion: 0,
      })
      .onConflictDoNothing({ target: [role.tenantId, role.code] });
    // FOR UPDATE: sync paralel di tenant yang sama antre per peran.
    const [row] = await tx
      .select({ id: role.id, version: role.defaultsVersion })
      .from(role)
      .where(and(eq(role.code, r.code), eq(role.isSystem, true)))
      .for('update');
    if (!row || row.version >= target) continue;
    const added = r.permissions.filter((p) => p.sinceVersion > row.version);
    if (added.length > 0) {
      await tx
        .insert(rolePermission)
        .values(
          added.map((p) => ({
            id: uuidv7(),
            tenantId: currentTenant,
            roleId: row.id,
            permission: p.permission,
          })),
        )
        .onConflictDoNothing();
    }
    await tx
      .update(role)
      .set({ defaultsVersion: target, updatedAt: sql`now()` })
      .where(eq(role.id, row.id));
  }
}
