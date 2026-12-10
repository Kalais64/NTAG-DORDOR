import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import {
  PERMISSION,
  ShiftSettingsResponseSchema,
  UpdateShiftSettingsRequestSchema,
  UpdateShiftSettingsResponseSchema,
} from '@seduhin/contracts';
import type { UpdateShiftSettingsRequest } from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  CurrentOutlet,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../../../platform/auth/index.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { ShiftSettingsService } from '../application/shift-settings.js';

/** CORE_SHIFT-002. Bearer backoffice; outlet target dari path (CORE_IAM-010), 404 bila tak terlihat. */
@Controller('outlets/:outletId/shift-settings')
@AuthSchemes('backoffice')
export class ShiftSettingsController {
  constructor(@Inject(ShiftSettingsService) private readonly service: ShiftSettingsService) {}

  @Get()
  @RequiresPermission(PERMISSION.iamOutletSettingsView)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async get(@CurrentBackoffice() p: BackofficePrincipal, @CurrentOutlet() o: ResolvedOutlet) {
    return encodeResponse(ShiftSettingsResponseSchema, await this.service.get(p, o));
  }

  @Put()
  @RequiresPermission(PERMISSION.shiftSettingsManage)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async put(
    @CurrentBackoffice() p: BackofficePrincipal,
    @CurrentOutlet() o: ResolvedOutlet,
    @Body(new ZodBody(UpdateShiftSettingsRequestSchema)) body: UpdateShiftSettingsRequest,
  ) {
    return encodeResponse(UpdateShiftSettingsResponseSchema, await this.service.update(p, o, body));
  }
}
