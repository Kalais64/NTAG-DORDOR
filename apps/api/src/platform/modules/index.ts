// API publik modul (PLATFORM-009): facade `ModuleStatus.isEnabled(tx, outletId, code)` + `@RequiresModule`.
export { MODULE_CACHE_TTL_MS, ModuleStatus } from './module-status.js';
export type { OutletModuleRow } from './module-status.js';
export { ModuleGuard, RequiresModule } from './module.guard.js';
export { ModulesController } from './modules.controller.js';
