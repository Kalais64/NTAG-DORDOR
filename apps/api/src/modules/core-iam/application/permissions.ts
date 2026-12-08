import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { role, rolePermission, user, userOutletRole } from '../infra/schema.js';

export interface EffectiveRole {
  roleId: string;
  roleCode: string;
}

/** Peran user di outlet: penugasan khusus outlet ini lebih diutamakan daripada "semua outlet" (`outlet_id` kosong). */
export async function effectiveRole(
  tx: Tx,
  userId: string,
  outletId: string,
): Promise<EffectiveRole | undefined> {
  const [row] = await tx
    .select({ roleId: role.id, roleCode: role.code })
    .from(userOutletRole)
    .innerJoin(
      role,
      and(eq(role.tenantId, userOutletRole.tenantId), eq(role.id, userOutletRole.roleId)),
    )
    .where(
      and(
        eq(userOutletRole.userId, userId),
        or(eq(userOutletRole.outletId, outletId), isNull(userOutletRole.outletId)),
      ),
    )
    .orderBy(sql`${userOutletRole.outletId} is null`)
    .limit(1);
  return row;
}

/** Peran efektif user di outlet memegang semua izin (tanpa cek status user; AuthGuard sudah mengeceknya). */
export async function roleHasAll(
  tx: Tx,
  userId: string,
  outletId: string,
  permissions: readonly string[],
): Promise<boolean> {
  const wanted = [...new Set(permissions)];
  const assigned = await effectiveRole(tx, userId, outletId);
  if (!assigned || wanted.length === 0) return false;
  const rows = await tx
    .select({ permission: rolePermission.permission })
    .from(rolePermission)
    .where(
      and(eq(rolePermission.roleId, assigned.roleId), inArray(rolePermission.permission, wanted)),
    );
  return rows.length === wanted.length;
}

/**
 * `CoreIam.hasPermission(tx, userId, outletId, permission)`: user `active` di tenant `tx` (RLS) dan peran efektifnya
 * di outlet memegang izin itu. Dibaca ulang per request (izin tidak disimpan di token), jadi pencabutan izin atau
 * penonaktifan user berlaku tanpa menunggu access token kedaluwarsa.
 */
export async function hasPermission(
  tx: Tx,
  userId: string,
  outletId: string,
  permission: string,
): Promise<boolean> {
  const [u] = await tx.select({ status: user.status }).from(user).where(eq(user.id, userId));
  if (u?.status !== 'active') return false;
  const assigned = await effectiveRole(tx, userId, outletId);
  if (!assigned) return false;
  const [granted] = await tx
    .select({ id: rolePermission.id })
    .from(rolePermission)
    .where(
      and(eq(rolePermission.roleId, assigned.roleId), eq(rolePermission.permission, permission)),
    )
    .limit(1);
  return granted !== undefined;
}
