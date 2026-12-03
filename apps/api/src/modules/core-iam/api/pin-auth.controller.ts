import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  PinLoginRequestSchema,
  PinLoginResponseSchema,
  StaffListResponseSchema,
} from '@seduhin/contracts';
import type { PinLoginRequest } from '@seduhin/contracts';

import { AuthSchemes, CurrentAuth, TokenService } from '../../../platform/auth/index.js';
import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { PinLogin } from '../application/pin-login.js';
import { StaffDirectory } from '../application/staff-directory.js';

/** CORE_IAM-001: daftar staf outlet perangkat + login PIN. Tenant/outlet hanya dari token (AuthGuard). */
@Controller()
export class PinAuthController {
  constructor(
    @Inject(PinLogin) private readonly pinLogin: PinLogin,
    @Inject(StaffDirectory) private readonly staff: StaffDirectory,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {}

  /** Token perangkat (layar pilih nama) atau access token PIN (memeriksa status perangkat tiap request). */
  @Get('pos/staff')
  @AuthSchemes('device', 'bearer')
  async listStaff(@CurrentAuth() auth: AuthPrincipal) {
    return encodeResponse(StaffListResponseSchema, await this.staff.list(auth.ctx, auth.outletId));
  }

  @Post('auth/pin')
  @HttpCode(200)
  @AuthSchemes('device')
  async login(
    @CurrentAuth() auth: AuthPrincipal,
    @Body(new ZodBody(PinLoginRequestSchema)) body: PinLoginRequest,
  ) {
    const res = await this.pinLogin.execute(auth.ctx, body.userId, body.pin);
    switch (res.kind) {
      case 'ok': {
        const { token } = await this.tokens.signAccess({
          sub: res.user.id,
          tid: auth.tenantId,
          oid: auth.outletId,
          did: auth.deviceId,
          ver: auth.ver,
        });
        return encodeResponse(PinLoginResponseSchema, {
          accessToken: token,
          expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          user: res.user,
        });
      }
      case 'invalid':
        throw new ApiException('INVALID_CREDENTIALS', 'Nama atau PIN salah', {
          attemptsLeft: res.attemptsLeft,
        });
      case 'locked':
        throw new ApiException('PIN_LOCKED', 'PIN terkunci sementara', {
          lockedUntil: res.lockedUntil.toISOString(),
        });
      case 'not_in_outlet':
        throw new ApiException('USER_NOT_IN_OUTLET', 'Staf tidak ditugaskan di outlet ini');
    }
  }
}
