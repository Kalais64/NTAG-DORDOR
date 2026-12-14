import type { DynamicModule } from '@nestjs/common';

import { CoreCatalogModule } from './modules/core-catalog/index.js';
import { CoreDeviceModule } from './modules/core-device/index.js';
import { CoreIamModule } from './modules/core-iam/index.js';
import { CorePosModule } from './modules/core-pos/index.js';
import { CoreShiftModule } from './modules/core-shift/index.js';
import { MODULE_DEFAULT_PERMISSIONS } from './permission-registry.js';
import type { ApiConfig } from './platform/config/api-config.js';
import { PlatformModule } from './platform/platform.module.js';
import type { PlatformOptions } from './platform/platform.module.js';

/** Modul ERP aktif di proses API (satu Nest module per modul ERP). */
export const ERP_MODULES = [
  CoreCatalogModule,
  CoreDeviceModule,
  CoreIamModule.forRoot(MODULE_DEFAULT_PERMISSIONS),
  CoreShiftModule,
  CorePosModule,
];

/**
 * Akar komposisi: satu-satunya tempat yang merangkai `platform/` dengan modul ERP. Akar = `PlatformModule`
 * (global) yang mengimpor modul ERP, sehingga AuthGuard global melihat `DEVICE_STATUS_PORT` (core-device),
 * `USER_STATUS_PORT` dan `PERMISSION_PORT` (core-iam).
 */
export function appModule(
  config: ApiConfig,
  options: Omit<PlatformOptions, 'imports'> & { extraImports?: PlatformOptions['imports'] } = {},
): DynamicModule {
  return PlatformModule.forRoot(config, {
    clock: options.clock,
    sse: options.sse,
    eventCatalog: options.eventCatalog,
    imports: [...ERP_MODULES, ...(options.extraImports ?? [])],
  });
}
