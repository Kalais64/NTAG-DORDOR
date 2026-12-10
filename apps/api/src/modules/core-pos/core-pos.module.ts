import { Module } from '@nestjs/common';

import { PosCatalogController } from './api/catalog.controller.js';
import { PosOrdersController } from './api/orders.controller.js';
import { PosTaxSettingsController } from './api/tax-settings.controller.js';
import { CreateCashOrder } from './application/create-cash-order.js';
import { PosOutletDefaultsHandler } from './application/outlet-defaults.handler.js';
import { OutletTaxSettingsService } from './application/outlet-tax-settings.js';
import { TaxSettingsRepository } from './infra/tax-settings.repository.js';

/**
 * Modul inti core-pos (E1: katalog POS CORE_CATALOG-001, order + bayar tunai CORE_POS-002, setelan bawaan outlet
 * CORE_POS-004, setelan pajak outlet backoffice CORE_POS-005).
 */
@Module({
  controllers: [PosCatalogController, PosOrdersController, PosTaxSettingsController],
  providers: [
    TaxSettingsRepository,
    CreateCashOrder,
    PosOutletDefaultsHandler,
    OutletTaxSettingsService,
  ],
})
export class CorePosModule {}
