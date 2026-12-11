// API publik provisioning (PLATFORM-004, CORE_IAM-004). `forProvisioning`/`forOperator` sengaja tidak diekspor:
// hanya use case di folder ini.
export { ProvisionTenant, ProvisionUsageError } from './provision-tenant.js';
export { CreateOutlet } from './create-outlet.js';
export { SyncTenantRoles } from './sync-roles.js';
export { ListOutletModules, ToggleOutletModule } from './module-toggle.js';
export type { RoleDefaultsSyncPort } from './sync-roles.js';
export { TenantCodeResolver } from './resolve-tenant-code.js';
export type { TenantResolution } from './resolve-tenant-code.js';
export { TENANT_DEFAULTS_PORT } from './tenant-defaults.port.js';
export type { TenantDefaultsInput, TenantDefaultsPort } from './tenant-defaults.port.js';
export { OUTLET_CREATOR_PORT } from './outlet-creator.port.js';
export type {
  OutletCreateInput,
  OutletCreateRejectCode,
  OutletCreateResult,
  OutletCreatorPort,
} from './outlet-creator.port.js';
export { ResetAccountPassword } from './reset-password.js';
export type { SessionRevokerPort } from './session-revoker.port.js';
