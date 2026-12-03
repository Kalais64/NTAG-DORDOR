import type { DynamicModule } from '@nestjs/common';

import type { ApiConfig } from './platform/config/api-config.js';
import { PlatformModule } from './platform/platform.module.js';

/**
 * Akar komposisi: satu-satunya tempat yang merangkai `platform/` dengan modul ERP (satu Nest module per modul).
 * Berupa fungsi, bukan kelas `@Module` kosong: Nest menerima DynamicModule berakar `PlatformModule`.
 */
export function appModule(config: ApiConfig): DynamicModule {
  const platform = PlatformModule.forRoot(config);
  return { ...platform, imports: [...(platform.imports ?? [])] };
}
