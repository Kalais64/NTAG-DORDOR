import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import {
  PERMISSION,
  TaxSettingsResponseSchema,
  UpdateTaxSettingsRequestSchema,
  UpdateTaxSettingsResponseSchema,
} from '@seduhin/contracts';
import type { UpdateTaxSettingsRequest } from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  CurrentOutlet,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { OutletTaxSettingsService } from '../application/outlet-tax-settings.js';

/**
 * CORE_POS-005 `GET|PUT /outlets/{outletId}/tax-settings` (Bearer backoffice). Outlet dari path lewat
 * `@PermissionScope` (404 bila tak terlihat, 403 tanpa izin di outlet itu); body divalidasi setelah otorisasi.
 */
@Controller('outlets')
@AuthSchemes('backoffice')
export class PosTaxSettingsController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(OutletTaxSettingsService) private readonly settings: OutletTaxSettingsService,
  ) {}

  @Get(':outletId/tax-settings')
  @RequiresPermission(PERMISSION.iamOutletSettingsView)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async get(@CurrentBackoffice() p: BackofficePrincipal, @CurrentOutlet() outlet: ResolvedOutlet) {
    // Gagal tertutup: `canEdit` dihitung per user; principal backoffice tanpa `userId` tidak boleh lolos sebagai ''.
    const userId = p.userId;
    if (!userId) throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    const res = await this.db.withTenant(p.ctx, (tx) => this.settings.get(tx, userId, outlet.id));
    return encodeResponse(TaxSettingsResponseSchema, res);
  }

  @Put(':outletId/tax-settings')
  @RequiresPermission(PERMISSION.posSettingsManage)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async put(
    @CurrentBackoffice() p: BackofficePrincipal,
    @CurrentOutlet() outlet: ResolvedOutlet,
    @Body(new ZodBody(UpdateTaxSettingsRequestSchema)) body: UpdateTaxSettingsRequest,
  ) {
    const res = await this.db.withTenant(p.ctx, (tx) => this.settings.update(tx, outlet.id, body));
    return encodeResponse(UpdateTaxSettingsResponseSchema, res);
  }
}
