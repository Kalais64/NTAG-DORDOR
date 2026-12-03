// API publik provisioning (PLATFORM-004). `forProvisioning` sengaja tidak diekspor: hanya use case di folder ini.
export { ProvisionTenant, ProvisionUsageError } from './provision-tenant.js';
export { TENANT_DEFAULTS_PORT } from './tenant-defaults.port.js';
export type { TenantDefaultsInput, TenantDefaultsPort } from './tenant-defaults.port.js';
