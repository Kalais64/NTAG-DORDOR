import { Body, Controller, Get, Inject, Post, Res } from '@nestjs/common';
import {
  CurrentShiftResponseSchema,
  OpenShiftRequestSchema,
  ShiftSchema,
} from '@seduhin/contracts';
import type { OpenShiftRequest, Shift } from '@seduhin/contracts';
import type { FastifyReply } from 'fastify';

import { CurrentAuth } from '../../../platform/auth/index.js';
import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { OpenShift } from '../application/open-shift.js';
import { defaultOpeningFloat, findOpenShift } from '../infra/shift.repository.js';
import type { ShiftRecord } from '../infra/shift.repository.js';

const toShift = (s: ShiftRecord): Shift => ({
  id: s.id,
  outletId: s.outletId,
  deviceId: s.deviceId,
  businessDate: s.businessDate,
  openingFloat: s.openingFloat,
  openedBy: s.openedBy,
  openedAt: s.openedAt.toISOString(),
  openedOffline: s.openedOffline,
  status: s.status,
});

/** CORE_SHIFT-001. Hanya Bearer (access token PIN, default AuthGuard); tenant/outlet/perangkat/user dari token. */
@Controller('shifts')
export class ShiftController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(OpenShift) private readonly openShift: OpenShift,
  ) {}

  /** Shift `open` perangkat ini (atau null) + kas awal default outlet; tanpa izin khusus. */
  @Get('current')
  async current(@CurrentAuth() auth: AuthPrincipal) {
    const body = await this.db.withTenant(auth.ctx, async (tx) => {
      const open = await findOpenShift(tx, auth.deviceId);
      return {
        shift: open ? toShift(open) : null,
        defaultOpeningFloat: await defaultOpeningFloat(tx, auth.outletId),
      };
    });
    return encodeResponse(CurrentShiftResponseSchema, body);
  }

  /** 201 shift baru · 200 kirim ulang ID sama dari perangkat ini · 403 · 409 (lihat `OpenShift`). */
  @Post('open')
  async open(
    @CurrentAuth() auth: AuthPrincipal,
    @Body(new ZodBody(OpenShiftRequestSchema)) body: OpenShiftRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { created, shift } = await this.openShift.execute(auth, body);
    void reply.status(created ? 201 : 200);
    return encodeResponse(ShiftSchema, toShift(shift));
  }
}
