import { PERMISSION } from '@seduhin/contracts';

// BR-01-6: satu sumber peran & izin bawaan untuk provisioning (PLATFORM-004) dan seed E1. Izin baru di rilis
// berikutnya ditambahkan dengan `sinceVersion` lebih tinggi; `syncSystemRoles` hanya menambah, tidak menghapus.
export type SystemRoleCode = 'owner' | 'manager' | 'kasir' | 'barista' | 'pelayan';

export interface DefaultPermission {
  readonly permission: string;
  readonly sinceVersion: number;
}

export interface DefaultRole {
  readonly code: SystemRoleCode;
  readonly name: string;
  readonly manualDiscountLimitBp: number;
  readonly permissions: readonly DefaultPermission[];
}

const v1 = (...permissions: string[]): DefaultPermission[] =>
  permissions.map((permission) => ({ permission, sinceVersion: 1 }));
const SELL = [PERMISSION.shiftOpen, PERMISSION.posOrderCreate, PERMISSION.posPaymentCash];

/** Matriks E1 (E1-seed.md §Peran & izin). Izin sensitif (void, refund, ...) masuk saat fiturnya dibangun. */
export const defaultRoles: readonly DefaultRole[] = [
  { code: 'owner', name: 'Owner', manualDiscountLimitBp: 10000, permissions: v1(...SELL) },
  { code: 'manager', name: 'Manager', manualDiscountLimitBp: 10000, permissions: v1(...SELL) },
  { code: 'kasir', name: 'Kasir', manualDiscountLimitBp: 0, permissions: v1(...SELL) },
  { code: 'barista', name: 'Barista/Dapur', manualDiscountLimitBp: 0, permissions: [] },
  {
    code: 'pelayan',
    name: 'Pelayan',
    manualDiscountLimitBp: 0,
    permissions: v1(PERMISSION.posOrderCreate),
  },
];

/** Versi rilis izin bawaan = `sinceVersion` tertinggi; disimpan di `role.defaults_version` setelah sync. */
export function defaultsVersionOf(roles: readonly DefaultRole[]): number {
  return Math.max(1, ...roles.flatMap((r) => r.permissions.map((p) => p.sinceVersion)));
}

/**
 * Izin bawaan modul opsional, didaftarkan modulnya sendiri (multi-provider DI `MODULE_DEFAULT_PERMISSIONS`,
 * arah mod → core). core-iam tidak mengenal izin modul opsional.
 */
export interface ModuleDefaultPermissions {
  readonly module: string;
  readonly grants: readonly (DefaultPermission & { readonly role: SystemRoleCode })[];
}
export const MODULE_DEFAULT_PERMISSIONS = Symbol('ModuleDefaultPermissions');

export function withModulePermissions(
  base: readonly DefaultRole[],
  modules: readonly ModuleDefaultPermissions[],
): DefaultRole[] {
  const grants = modules.flatMap((m) => m.grants);
  return base.map((r) => ({
    ...r,
    permissions: [
      ...r.permissions,
      ...grants
        .filter((g) => g.role === r.code)
        .map(({ permission, sinceVersion }) => ({ permission, sinceVersion })),
    ],
  }));
}
