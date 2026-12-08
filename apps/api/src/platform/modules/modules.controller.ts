import { Controller, Get, Inject, Param } from '@nestjs/common';
import { AVAILABLE_OPTIONAL_MODULES, OutletModulesResponseSchema } from '@seduhin/contracts';
import type { z } from 'zod';

import { AuthSchemes, CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthPrincipal } from '../auth/auth.decorators.js';
import { ApiException } from '../http/api-exception.js';
import { encodeResponse } from '../http/zod.js';
import { TenantDb } from '../tenancy/with-tenant.js';
import { ModuleStatus } from './module-status.js';

/** `GET /outlets/:outletId/modules` (PLATFORM-009): status modul opsional tersedia, untuk menyembunyikan UI. */
@Controller()
export class ModulesController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(ModuleStatus) private readonly status: ModuleStatus,
  ) {}

  @Get('outlets/:outletId/modules')
  @AuthSchemes('bearer', 'device')
  async list(
    @Param('outletId') outletId: string,
    @CurrentAuth() auth: AuthPrincipal,
  ): Promise<z.input<typeof OutletModulesResponseSchema>> {
    if (outletId !== auth.outletId) throw new ApiException('NOT_FOUND', 'Tidak ditemukan');
    const rows = await this.db.withTenant(auth.ctx, (tx) => this.status.forOutlet(tx, outletId));
    return encodeResponse(OutletModulesResponseSchema, {
      modules: AVAILABLE_OPTIONAL_MODULES.map((code) => {
        const row = rows.find((r) => r.module === code);
        return {
          code,
          enabled: row?.enabled ?? false,
          config: (row?.config ?? {}) as Record<string, unknown>,
        };
      }),
    });
  }
}
