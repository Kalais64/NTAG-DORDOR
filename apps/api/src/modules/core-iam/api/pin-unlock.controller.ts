import { Body, Controller, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  PERMISSION,
  PinUnlockParamsSchema,
  PinUnlockRequestSchema,
  PinUnlockResponseSchema,
} from '@seduhin/contracts';
import type { PinUnlockRequest } from '@seduhin/contracts';

import { CurrentAuth, RequiresPermission } from '../../../platform/auth/index.js';
import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { PinUnlock } from '../application/pin-unlock.js';

/**
 * CORE_IAM-002: buka kunci/blokir PIN staf oleh pemegang `iam.pin.unlock` yang login PIN (`Bearer`) di perangkat outlet
 * target. Tenant/outlet/pembuka hanya dari token; `userId` path tak sah atau tenant lain → 404 (sebelum cek hierarki,
 * jadi tidak membocorkan peran user tenant lain); peran target tidak di bawah pembuka → 403 `ROLE_HIERARCHY`.
 * `userId` dinormalisasi huruf kecil oleh kontrak sebelum dipakai (QA-I002-01: UUID huruf besar tidak boleh lolos cek
 * diri sendiri).
 */
@Controller()
export class PinUnlockController {
  constructor(@Inject(PinUnlock) private readonly unlock: PinUnlock) {}

  @Post('iam/users/:userId/pin-unlock')
  @HttpCode(200)
  @RequiresPermission(PERMISSION.iamPinUnlock)
  async pinUnlock(
    @CurrentAuth() auth: AuthPrincipal,
    @Param() params: unknown,
    @Body(new ZodBody(PinUnlockRequestSchema)) body: PinUnlockRequest,
  ) {
    const parsed = PinUnlockParamsSchema.safeParse(params);
    if (!parsed.success) throw new ApiException('NOT_FOUND', 'Staf tidak ditemukan');
    const { userId } = parsed.data;
    const res = await this.unlock.execute(auth.ctx, userId, body.reason);
    switch (res.kind) {
      case 'ok':
        return encodeResponse(PinUnlockResponseSchema, { userId, pinStatus: 'normal' });
      case 'self':
        throw new ApiException('FORBIDDEN', 'Tidak bisa membuka PIN sendiri');
      case 'not_found':
        throw new ApiException('NOT_FOUND', 'Staf tidak ditemukan');
      case 'role_hierarchy':
        throw new ApiException('ROLE_HIERARCHY', 'Peran staf ini setara atau di atas peran Anda');
      case 'not_in_outlet':
        throw new ApiException('USER_NOT_IN_OUTLET', 'Staf tidak ditugaskan di outlet ini');
    }
  }
}
