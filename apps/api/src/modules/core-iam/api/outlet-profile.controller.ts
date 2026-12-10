import { Body, Controller, Get, Inject, Patch } from '@nestjs/common';
import {
  OutletProfileResponseSchema,
  PERMISSION,
  UpdateOutletProfileRequestSchema,
} from '@seduhin/contracts';
import type { UpdateOutletProfileRequest } from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  CurrentOutlet,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { OutletProfileService } from '../application/outlet-profile.js';

/** CORE_IAM-009. Bearer backoffice; outlet target dari path (CORE_IAM-010), 404 bila tak terlihat. */
@Controller('outlets/:outletId/profile')
@AuthSchemes('backoffice')
export class OutletProfileController {
  constructor(
    @Inject(OutletProfileService) private readonly service: OutletProfileService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @RequiresPermission(PERMISSION.iamOutletSettingsView)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async get(@CurrentBackoffice() p: BackofficePrincipal, @CurrentOutlet() o: ResolvedOutlet) {
    return encodeResponse(
      OutletProfileResponseSchema,
      await this.service.get(p, o, this.clock.now()),
    );
  }

  @Patch()
  @RequiresPermission(PERMISSION.iamOutletManage)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  async patch(
    @CurrentBackoffice() p: BackofficePrincipal,
    @CurrentOutlet() o: ResolvedOutlet,
    @Body(new ZodBody(UpdateOutletProfileRequestSchema)) body: UpdateOutletProfileRequest,
  ) {
    const res = await this.service.update(p, o, body, this.clock.now());
    return encodeResponse(OutletProfileResponseSchema, res);
  }
}
