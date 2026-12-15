import { Controller, Get, Inject } from '@nestjs/common';
import { PosCatalogResponseSchema } from '@seduhin/contracts';

import { CurrentAuth } from '../../../platform/auth/index.js';
import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { encodeResponse } from '../../../platform/http/zod.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { CoreCatalog } from '../../core-catalog/index.js';
import { TaxSettingsRepository } from '../infra/tax-settings.repository.js';

/**
 * CORE_CATALOG-001 `GET /pos/catalog`: menu tenant (facade core-catalog) + setelan pajak outlet (milik core-pos) dalam
 * satu transaksi `withTenant`, jadi keduanya konsisten. Ditaruh di core-pos karena core-pos → core-catalog sudah
 * menjadi tepi DAG; core-catalog tidak boleh memanggil balik core-pos. Hanya Bearer (access token PIN, default
 * AuthGuard); tenant/outlet dari token.
 */
@Controller()
export class PosCatalogController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TaxSettingsRepository) private readonly taxSettings: TaxSettingsRepository,
  ) {}

  @Get('pos/catalog')
  async catalog(@CurrentAuth() auth: AuthPrincipal) {
    const body = await this.db.withTenant(auth.ctx, async (tx) => {
      const menu = await CoreCatalog.posMenu(tx);
      const taxSettings = await this.taxSettings.forOutlet(tx, auth.outletId);
      const catalogVersion = await CoreCatalog.currentVersion(tx, auth.outletId);
      return { ...menu, taxSettings, catalogVersion };
    });
    return encodeResponse(PosCatalogResponseSchema, body);
  }
}
