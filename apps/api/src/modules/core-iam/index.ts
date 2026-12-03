// Facade publik core-iam. Modul lain, seed, dan CLI hanya mengimpor dari sini (bukan domain/ atau infra/).
export {
  MODULE_DEFAULT_PERMISSIONS,
  defaultRoles,
  defaultsVersionOf,
  withModulePermissions,
} from './domain/default-roles.js';
export type {
  DefaultPermission,
  DefaultRole,
  ModuleDefaultPermissions,
  SystemRoleCode,
} from './domain/default-roles.js';
export { syncSystemRoles } from './application/sync-system-roles.js';
export { TenantDefaultsAdapter } from './infra/tenant-defaults.adapter.js';
