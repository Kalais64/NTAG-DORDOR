// API publik modul (PLATFORM-009): facade `ModuleStatus.isEnabled(tx, outletId, code)` + `@RequiresModule`.
export { MODULE_CACHE_TTL_MS, ModuleStatus } from './module-status.js';
export type { OutletModuleRow } from './module-status.js';
export { ModuleGuard, RequiresModule } from './module.guard.js';
export { ModulesController } from './modules.controller.js';
// PLATFORM-010: penulis `outlet_module` (dipanggil CLI operator di platform/provisioning) + port outlet (adapter core-iam).
export { DEFAULT_MATRIX, dependencyRejection, setOutletModule } from './activation.js';
export type { ModuleMatrix, SetOutletModuleInput, SetOutletModuleResult } from './activation.js';
export { OUTLET_LOOKUP_PORT } from './outlet-lookup.port.js';
export type { OutletLifecycle, OutletLookupPort, OutletRef } from './outlet-lookup.port.js';
