// Facade publik core-iam. Modul lain, seed, CLI, dan akar komposisi hanya mengimpor dari sini
// (bukan domain/, application/, atau infra/).
import { createOutlet } from './application/create-outlet.js';
import { outletClock } from './application/outlet-clock.js';
import { outletCode } from './application/outlet-code.js';
import { outletIdsOfTenant } from './application/outlet-ids.js';
import { hasPermission, permittedOutlets } from './application/permissions.js';

export {
  CORE_IAM_DEFAULT_PERMISSIONS,
  PermissionRegistryError,
  buildPermissionRegistry,
  defaultRoles,
  grantTo,
} from './domain/default-roles.js';
export type {
  DefaultGrant,
  DefaultRole,
  ModuleDefaultPermissions,
  ModuleId,
  PermissionRegistry,
  SystemRoleCode,
} from './domain/default-roles.js';
export { PERMISSION_REGISTRY } from './infra/permission.adapter.js';
export { syncSystemRoles } from './application/sync-system-roles.js';
export { TenantDefaultsAdapter } from './infra/tenant-defaults.adapter.js';
export { OutletCreatorAdapter } from './infra/outlet-creator.adapter.js';
export { OutletLookupAdapter } from './infra/outlet-lookup.adapter.js';
export { RoleDefaultsSyncAdapter } from './infra/role-defaults-sync.adapter.js';
export { SessionRevokerAdapter } from './infra/session-revoker.adapter.js';
export { CoreIamModule } from './core-iam.module.js';
export { OutletNotFoundError } from './application/outlet-clock.js';
export type { OutletClock } from './application/outlet-clock.js';

/** Facade sinkron core-iam; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`). */
export const CoreIam = {
  /** Zona waktu + jam tutup hari outlet; `OutletNotFoundError` bila outlet tidak ada di tenant `tx`. */
  outletClock,
  /** Kode outlet (prefiks nomor nota); `OutletNotFoundError` bila outlet tidak ada di tenant `tx`. */
  outletCode,
  /** ID semua outlet tenant `tx`, semua status, urut id (CORE_CATALOG-003 `bumpVersionOnce`). */
  outletIdsOfTenant,
  /** User aktif dan peran efektifnya di outlet memegang izin (mis. `shift.open`), dibaca ulang per panggilan. */
  hasPermission,
  /**
   * Outlet tempat user aktif memegang izin (urut id; CORE_IAM-010). Wajib dipakai use case route
   * `@PermissionScope({scope:'any_outlet'})` untuk mempersempit sasaran; tidak dari `platform/`.
   */
  permittedOutlets,
  /** Buat outlet `setup` (kunci kuota, audit, `OutletCreated@1`); penolakan = `{ok:false, code}` teraudit. */
  createOutlet,
} as const;
