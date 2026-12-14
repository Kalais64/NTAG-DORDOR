import { Module } from '@nestjs/common';

import { CatalogCsvController } from './api/catalog-csv.controller.js';
import { MenuCsv } from './application/menu-csv.js';

/** Modul inti core-catalog: katalog lewat CSV (CORE_CATALOG-002); baca katalog lewat facade `CoreCatalog`. */
@Module({
  controllers: [CatalogCsvController],
  providers: [MenuCsv],
})
export class CoreCatalogModule {}
