import { Module } from '@nestjs/common';

import { PosCatalogController } from './api/catalog.controller.js';
import { PosOrdersController } from './api/orders.controller.js';
import { PosPaymentMethodsController } from './api/payment-methods.controller.js';
import { PosTaxSettingsController } from './api/tax-settings.controller.js';
import { CreateCashOrder } from './application/create-cash-order.js';
import { PosOutletDefaultsHandler } from './application/outlet-defaults.handler.js';
import { OutletPaymentMethodsService } from './application/outlet-payment-methods.js';
import { OutletTaxSettingsService } from './application/outlet-tax-settings.js';
import { PaymentMethodRepository } from './infra/payment-method.repository.js';
import { TaxSettingsRepository } from './infra/tax-settings.repository.js';

/**
 * Modul inti core-pos (E1: katalog POS CORE_CATALOG-001, order + bayar tunai CORE_POS-002, setelan bawaan outlet
 * CORE_POS-004, setelan pajak outlet backoffice CORE_POS-005, setelan metode bayar CORE_POS-006).
 */
@Module({
  controllers: [
    PosCatalogController,
    PosOrdersController,
    PosTaxSettingsController,
    PosPaymentMethodsController,
  ],
  providers: [
    TaxSettingsRepository,
    CreateCashOrder,
    PosOutletDefaultsHandler,
    OutletTaxSettingsService,
    PaymentMethodRepository,
    OutletPaymentMethodsService,
  ],
})
export class CorePosModule {}
