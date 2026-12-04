import { Module } from '@nestjs/common';

import { PosCatalogController } from './api/catalog.controller.js';
import { PosOrdersController } from './api/orders.controller.js';
import { CreateCashOrder } from './application/create-cash-order.js';
import { TaxSettingsRepository } from './infra/tax-settings.repository.js';

/** Modul inti core-pos (E1: katalog POS CORE_CATALOG-001, order + bayar tunai CORE_POS-002). */
@Module({
  controllers: [PosCatalogController, PosOrdersController],
  providers: [TaxSettingsRepository, CreateCashOrder],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- kelas @Module Nest memang kosong (lihat Usulan allowWithDecorator)
export class CorePosModule {}
