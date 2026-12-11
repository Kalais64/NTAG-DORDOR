import { Body, Controller, Get, Inject, Param, Patch } from '@nestjs/common';
import {
  EntityIdSchema,
  PERMISSION,
  PaymentMethodsResponseSchema,
  UpdatePaymentMethodRequestSchema,
  UpdatePaymentMethodResponseSchema,
} from '@seduhin/contracts';
import type { UpdatePaymentMethodRequest } from '@seduhin/contracts';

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
import { OutletPaymentMethodsService } from '../application/outlet-payment-methods.js';

/**
 * CORE_POS-006 `GET /outlets/{outletId}/payment-methods`, `PATCH …/{methodId}` (Bearer backoffice). Outlet dari path
 * lewat `@PermissionScope` (404 bila tak terlihat, 403 tanpa izin di outlet itu); `methodId` tak sah → 404.
 */
@Controller('outlets')
@AuthSchemes('backoffice')
export class PosPaymentMethodsController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(OutletPaymentMethodsService) private readonly methods: OutletPaymentMethodsService,
  ) {}

  @Get(':outletId/payment-methods')
  @RequiresPermission(PERMISSION.iamOutletSettingsView)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async list(@CurrentBackoffice() p: BackofficePrincipal, @CurrentOutlet() outlet: ResolvedOutlet) {
    // Gagal tertutup: `canEdit` dihitung per user; principal tanpa `userId` tidak boleh lolos sebagai ''.
    const userId = p.userId;
    if (!userId) throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    const res = await this.db.withTenant(p.ctx, (tx) => this.methods.list(tx, userId, outlet.id));
    return encodeResponse(PaymentMethodsResponseSchema, res);
  }

  @Patch(':outletId/payment-methods/:methodId')
  @RequiresPermission(PERMISSION.posSettingsManage)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async update(
    @CurrentBackoffice() p: BackofficePrincipal,
    @CurrentOutlet() outlet: ResolvedOutlet,
    @Param('methodId') rawMethodId: string,
    @Body(new ZodBody(UpdatePaymentMethodRequestSchema)) body: UpdatePaymentMethodRequest,
  ) {
    const methodId = EntityIdSchema.safeParse(rawMethodId);
    if (!methodId.success) throw new ApiException('NOT_FOUND', 'Metode bayar tidak ditemukan');
    const res = await this.db.withTenant(p.ctx, (tx) =>
      this.methods.update(tx, outlet.id, methodId.data, body),
    );
    return encodeResponse(UpdatePaymentMethodResponseSchema, res);
  }
}
