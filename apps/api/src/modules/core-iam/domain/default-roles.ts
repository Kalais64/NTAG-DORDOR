import { PERMISSION, PermissionCodeSchema } from '@seduhin/contracts';

// BR-01-6 + CORE_IAM-002: lima peran sistem (tanpa izin) + registry izin bawaan per modul pemilik. Setiap modul
// mendaftarkan izinnya sendiri (`<MODUL>_DEFAULT_PERMISSIONS`, diekspor facade-nya); akar komposisi merangkai
// daftar itu (arah modul → core-iam, ADR-001). `syncSystemRoles` mencatat yang pernah diterapkan di buku
// `iam.role_default_grant`, jadi izin bawaan hanya ditambah sekali dan yang dicabut tidak kembali.
export type SystemRoleCode = 'owner' | 'manager' | 'kasir' | 'barista' | 'pelayan';

export interface DefaultRole {
  readonly code: SystemRoleCode;
  readonly name: string;
  readonly manualDiscountLimitBp: number;
}

export const defaultRoles: readonly DefaultRole[] = [
  { code: 'owner', name: 'Owner', manualDiscountLimitBp: 10000 },
  { code: 'manager', name: 'Manager', manualDiscountLimitBp: 10000 },
  { code: 'kasir', name: 'Kasir', manualDiscountLimitBp: 0 },
  { code: 'barista', name: 'Barista/Dapur', manualDiscountLimitBp: 0 },
  { code: 'pelayan', name: 'Pelayan', manualDiscountLimitBp: 0 },
];

/**
 * Prefiks izin = schema Postgres modul (ERD §2). Modul hanya boleh mendaftarkan izin berprefiks miliknya;
 * modul baru menambah barisnya di sini (core-iam mengenal nama modul, bukan izinnya).
 */
export const MODULE_PERMISSION_PREFIX = {
  'core-iam': 'iam',
  'core-device': 'device',
  'core-catalog': 'catalog',
  'core-pos': 'pos',
  'core-shift': 'shift',
  'core-report': 'report',
  'mod-table-qr': 'table_qr',
  'mod-kds': 'kds',
  'mod-inventory': 'inventory',
  'mod-procurement': 'procurement',
  'mod-crm': 'crm',
  'mod-delivery': 'delivery',
  'mod-accounting': 'accounting',
} as const;
export type ModuleId = keyof typeof MODULE_PERMISSION_PREFIX;

export interface DefaultGrant {
  readonly role: SystemRoleCode;
  readonly permission: string;
}

/** Izin bawaan satu modul, didaftarkan modul itu sendiri. */
export interface ModuleDefaultPermissions {
  readonly module: ModuleId;
  readonly grants: readonly DefaultGrant[];
}

/** Registry tervalidasi: daftar datar (peran, izin) dari semua modul. */
export type PermissionRegistry = readonly DefaultGrant[];

export class PermissionRegistryError extends Error {
  override readonly name = 'PermissionRegistryError';
}

const ROLE_CODES = new Set<string>(defaultRoles.map((r) => r.code));

/**
 * Gabung + validasi registry. Galat (app gagal start / CLI berhenti): modul terdaftar dua kali, kode izin tidak sah,
 * prefiks bukan milik modul pendaftar, peran tidak dikenal, atau pasangan (peran, izin) ganda.
 */
export function buildPermissionRegistry(
  modules: readonly ModuleDefaultPermissions[],
): PermissionRegistry {
  const seenModules = new Set<string>();
  const seen = new Set<string>();
  const out: DefaultGrant[] = [];
  for (const m of modules) {
    if (seenModules.has(m.module)) throw new PermissionRegistryError(`modul ${m.module} ganda`);
    seenModules.add(m.module);
    const prefix = `${MODULE_PERMISSION_PREFIX[m.module]}.`;
    for (const g of m.grants) {
      const where = `${m.module}: ${g.role}/${g.permission}`;
      if (!PermissionCodeSchema.safeParse(g.permission).success)
        throw new PermissionRegistryError(`kode izin tidak sah (${where})`);
      if (!g.permission.startsWith(prefix))
        throw new PermissionRegistryError(`prefiks bukan milik modul, wajib ${prefix} (${where})`);
      if (!ROLE_CODES.has(g.role)) throw new PermissionRegistryError(`peran asing (${where})`);
      const key = `${g.role}\u0000${g.permission}`;
      if (seen.has(key)) throw new PermissionRegistryError(`pasangan ganda (${where})`);
      seen.add(key);
      out.push({ role: g.role, permission: g.permission });
    }
  }
  return out;
}

/** Bantu tulis registry: satu izin untuk beberapa peran. */
export const grantTo = (permission: string, ...roles: SystemRoleCode[]): DefaultGrant[] =>
  roles.map((role) => ({ role, permission }));

/**
 * Izin bawaan milik core-iam: buka kunci PIN (CORE_IAM-002) dan baca halaman setelan outlet (CORE_IAM-010 putusan
 * 9 Des; pertama dipakai CORE_SHIFT-002) dan kelola staf (CORE_IAM-007), Owner & Manager; ubah profil outlet
 * (CORE_IAM-009) Owner.
 */
export const CORE_IAM_DEFAULT_PERMISSIONS: ModuleDefaultPermissions = {
  module: 'core-iam',
  grants: [
    ...grantTo(PERMISSION.iamPinUnlock, 'owner', 'manager'),
    ...grantTo(PERMISSION.iamOutletSettingsView, 'owner', 'manager'),
    ...grantTo(PERMISSION.iamOutletManage, 'owner'),
    ...grantTo(PERMISSION.iamStaffManage, 'owner', 'manager'),
  ],
};
