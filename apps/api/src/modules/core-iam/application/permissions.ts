import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { canActOn } from '../domain/role-hierarchy.js';
import type { HierarchyVerdict, RoleGrants } from '../domain/role-hierarchy.js';
import { outlet, role, rolePermission, user, userOutletRole } from '../infra/schema.js';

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

/** Penugasan user (`null` = semua outlet) → perannya memegang SEMUA izin `wanted` (CORE_IAM-010). */
async function assignmentGrants(
  tx: Tx,
  userId: string,
  wanted: readonly string[],
): Promise<Map<string | null, boolean>> {
  const assigned = await tx
    .select({ outletId: userOutletRole.outletId, roleId: userOutletRole.roleId })
    .from(userOutletRole)
    .where(eq(userOutletRole.userId, userId));
  const roles = [...new Set(assigned.map((a) => a.roleId))];
  const holding =
    roles.length === 0 || wanted.length === 0
      ? []
      : await tx
          .select({ roleId: rolePermission.roleId })
          .from(rolePermission)
          .where(
            and(inArray(rolePermission.roleId, roles), inArray(rolePermission.permission, wanted)),
          )
          .groupBy(rolePermission.roleId)
          .having(sql`count(*) = ${wanted.length}`);
  const ok = new Set(holding.map((h) => h.roleId));
  return new Map(assigned.map((a) => [a.outletId, ok.has(a.roleId)]));
}

/**
 * Outlet tenant `tx` (RLS) yang peran EFEKTIF user di outlet itu memegang SEMUA izin: penugasan khusus outlet
 * mengalahkan penugasan semua outlet, jadi izin tidak pernah tersebar antar outlet. Urut id.
 */
export async function outletsWithAll(
  tx: Tx,
  userId: string,
  permissions: readonly string[],
): Promise<string[]> {
  const grants = await assignmentGrants(tx, userId, [...new Set(permissions)]);
  const tenantWide = grants.get(null);
  const candidates =
    tenantWide === undefined
      ? [...grants.keys()].filter((o): o is string => o !== null)
      : (await tx.select({ id: outlet.id }).from(outlet)).map((o) => o.id);
  return candidates.filter((o) => grants.get(o) ?? tenantWide === true).sort();
}

/** Penugasan semua outlet memegang SEMUA izin dan tidak ada penugasan khusus outlet yang tidak memegangnya. */
export async function hasAllTenantWide(
  tx: Tx,
  userId: string,
  permissions: readonly string[],
): Promise<boolean> {
  const grants = await assignmentGrants(tx, userId, [...new Set(permissions)]);
  return grants.get(null) === true && [...grants.values()].every(Boolean);
}

/**
 * `CoreIam.permittedOutlets(tx, userId, permission)`: outlet tempat user `active` memegang izin, untuk use case route
 * `@PermissionScope({scope:'any_outlet'})` yang wajib mempersempit sasaran. Tidak dipanggil dari `platform/`.
 */
export async function permittedOutlets(
  tx: Tx,
  userId: string,
  permission: string,
): Promise<string[]> {
  const [u] = await tx.select({ status: user.status }).from(user).where(eq(user.id, userId));
  if (u?.status !== 'active') return [];
  return outletsWithAll(tx, userId, [permission]);
}

/**
 * Hierarki peran (`canActOn`, CORE_IAM-002/007): peran efektif pelaku di outlet vs semua peran target di tenant (RLS).
 * `targetRoles` = kode peran target (untuk audit penolakan).
 */
export async function hierarchyVerdict(
  tx: Tx,
  actorUserId: string,
  outletId: string,
  targetUserId: string,
): Promise<HierarchyVerdict & { targetRoles: string[] }> {
  const actor = await effectiveRole(tx, actorUserId, outletId);
  const targets = await tx
    .selectDistinct({ roleId: role.id, roleCode: role.code })
    .from(userOutletRole)
    .innerJoin(
      role,
      and(eq(role.tenantId, userOutletRole.tenantId), eq(role.id, userOutletRole.roleId)),
    )
    .where(eq(userOutletRole.userId, targetUserId));
  const targetRoles = [...new Set(targets.map((t) => t.roleCode))].sort();
  // Pelaku kehilangan peran di outlet setelah AuthGuard (balapan pencabutan) → tolak, bukan galat.
  if (!actor) {
    return { ok: false, ownerOnly: false, outranked: [], missingPermissions: [], targetRoles };
  }
  const grants = await roleGrants(tx, [actor.roleId, ...targets.map((t) => t.roleId)]);
  const verdict = canActOn(
    grants(actor.roleId),
    targets.map((t) => grants(t.roleId)),
  );
  return { ...verdict, targetRoles };
}

/** Peran (tenant `tx`, RLS; `ids` ≥1) beserta izinnya untuk `canActOn`; id yang tidak ada = invarian rusak (galat, tanpa default). */
export async function roleGrants(
  tx: Tx,
  ids: readonly string[],
): Promise<(id: string) => RoleGrants> {
  const roleIds = [...new Set(ids)];
  const roles = await tx
    .select({ id: role.id, code: role.code, isSystem: role.isSystem })
    .from(role)
    .where(inArray(role.id, roleIds));
  const perms = await tx
    .select({ roleId: rolePermission.roleId, permission: rolePermission.permission })
    .from(rolePermission)
    .where(inArray(rolePermission.roleId, roleIds));
  return (id) => {
    const r = roles.find((x) => x.id === id);
    // FK penugasan → peran (tenant sama, RLS) menjamin barisnya ada; hilang = invarian rusak, jangan diberi default.
    if (!r) throw new Error(`Invarian: peran ${id} penugasan tidak ditemukan`);
    return {
      code: r.code,
      isSystem: r.isSystem,
      permissions: perms.filter((p) => p.roleId === id).map((p) => p.permission),
    };
  };
}
