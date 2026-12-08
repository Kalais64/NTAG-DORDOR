import { and, eq, sql } from 'drizzle-orm';

import { uuidv7 } from '../../../platform/db/uuidv7.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { defaultRoles } from '../domain/default-roles.js';
import type { DefaultGrant, PermissionRegistry } from '../domain/default-roles.js';
import { role, roleDefaultGrant, rolePermission } from '../infra/schema.js';

const currentTenant = sql<string>`platform.current_tenant_id()`;

/**
 * Sinkron peran sistem tenant konteks (provisioning, seed E1, sync tenant yang ada; CORE_IAM-002). Idempoten:
 * membuat peran sistem yang belum ada, mencatat izin bawaan registry di buku `role_default_grant`
 * (`ON CONFLICT DO NOTHING RETURNING`), lalu HANYA untuk baris yang baru tercatat menambah `role_permission`.
 * Tidak pernah menghapus; izin bawaan yang sengaja dicabut operator tidak kembali (barisnya sudah ada di buku).
 * Sync paralel aman: unik buku membuat hanya satu transaksi yang menerima baris baru.
 */
export async function syncSystemRoles(
  tx: Tx,
  registry: PermissionRegistry,
): Promise<DefaultGrant[]> {
  const added: DefaultGrant[] = [];
  for (const r of defaultRoles) {
    await tx
      .insert(role)
      .values({
        id: uuidv7(),
        tenantId: currentTenant,
        code: r.code,
        name: r.name,
        isSystem: true,
        manualDiscountLimitBp: r.manualDiscountLimitBp,
      })
      .onConflictDoNothing({ target: [role.tenantId, role.code] });
    const permissions = registry.filter((g) => g.role === r.code).map((g) => g.permission);
    if (permissions.length === 0) continue;
    const [row] = await tx
      .select({ id: role.id })
      .from(role)
      .where(and(eq(role.code, r.code), eq(role.isSystem, true)));
    if (!row) continue; // kode dipakai peran kustom tenant: bukan peran sistem, tidak disentuh
    const fresh = await tx
      .insert(roleDefaultGrant)
      .values(
        permissions.map((permission) => ({
          id: uuidv7(),
          tenantId: currentTenant,
          roleId: row.id,
          permission,
        })),
      )
      .onConflictDoNothing()
      .returning({ permission: roleDefaultGrant.permission });
    if (fresh.length === 0) continue;
    await tx
      .insert(rolePermission)
      .values(
        fresh.map(({ permission }) => ({
          id: uuidv7(),
          tenantId: currentTenant,
          roleId: row.id,
          permission,
        })),
      )
      .onConflictDoNothing();
    added.push(...fresh.map(({ permission }) => ({ role: r.code, permission })));
  }
  return added;
}
