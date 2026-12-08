import { Module } from '@nestjs/common';

import { PosCatalogController } from './api/catalog.controller.js';
import { PosOrdersController } from './api/orders.controller.js';
import { CreateCashOrder } from './application/create-cash-order.js';
import { PosOutletDefaultsHandler } from './application/outlet-defaults.handler.js';
import { TaxSettingsRepository } from './infra/tax-settings.repository.js';

/**
 * Modul inti core-pos (E1: katalog POS CORE_CATALOG-001, order + bayar tunai CORE_POS-002, setelan bawaan outlet
 * CORE_POS-004).
 */
@Module({
  controllers: [PosCatalogController, PosOrdersController],
  providers: [TaxSettingsRepository, CreateCashOrder, PosOutletDefaultsHandler],
})
export class CorePosModule {}
