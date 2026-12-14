import { Module } from '@nestjs/common';

import { CatalogCsvController } from './api/catalog-csv.controller.js';

/** Modul inti core-catalog (CORE_CATALOG-002: ekspor & impor CSV katalog backoffice). */
@Module({
  controllers: [CatalogCsvController],
})
export class CoreCatalogModule {}
