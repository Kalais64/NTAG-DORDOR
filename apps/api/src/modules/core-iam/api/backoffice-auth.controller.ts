import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  BACKOFFICE_LOGIN_FAILED_MESSAGE,
  BackofficeLoginRequestSchema,
  BackofficeLoginResponseSchema,
  BackofficeMeResponseSchema,
  BackofficeSessionSchema,
  SelectTenantRequestSchema,
} from '@seduhin/contracts';
import type {
  BackofficeLoginRequest,
  BackofficeSession,
  SelectTenantRequest,
} from '@seduhin/contracts';
import type { FastifyRequest } from 'fastify';

import { AuthSchemes, CurrentBackoffice, Public } from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { BackofficeLogin } from '../application/backoffice-login.js';
import type { BackofficeSessionOut } from '../application/backoffice-login.js';
import { BackofficeMe } from '../application/backoffice-me.js';

export const sessionBody = (s: BackofficeSessionOut): BackofficeSession => ({
  accessToken: s.accessToken,
  expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  refreshToken: s.refreshToken,
  refreshExpiresAt: s.refreshExpiresAt.toISOString(),
});

/**
 * CORE_IAM-005: login backoffice (akun global), pilih brand, `/bo/me`. Refresh/logout backoffice = route bersama
 * `/auth/refresh|logout` tanpa header `Device` (PinAuthController). Tenant hanya dari tiket/token bertanda tangan.
 */
@Controller()
export class BackofficeAuthController {
  constructor(
    @Inject(BackofficeLogin) private readonly login: BackofficeLogin,
    @Inject(BackofficeMe) private readonly profile: BackofficeMe,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  @Public()
  async postLogin(
    @Body(new ZodBody(BackofficeLoginRequestSchema)) body: BackofficeLoginRequest,
    @Req() req: FastifyRequest,
  ) {
    const res = await this.login.login(body.email, body.password, {
      ip: req.ip,
      requestId: req.id,
    });
    switch (res.kind) {
      case 'session':
        return encodeResponse(BackofficeLoginResponseSchema, {
          next: 'session',
          ...sessionBody(res.session),
        });
      case 'select_tenant':
        return encodeResponse(BackofficeLoginResponseSchema, {
          next: 'select_tenant',
          tenants: res.tenants,
        });
      case 'password_change_required':
        throw new ApiException('PASSWORD_CHANGE_REQUIRED', 'Kata sandi sementara wajib diganti', {
          changeTicket: res.changeTicket,
        });
      case 'no_active_membership':
        throw new ApiException('NO_ACTIVE_MEMBERSHIP', 'Akun tidak punya keanggotaan aktif');
      case 'failed':
        throw new ApiException('LOGIN_FAILED', BACKOFFICE_LOGIN_FAILED_MESSAGE);
    }
  }

  @Post('auth/select-tenant')
  @HttpCode(200)
  @Public()
  async selectTenant(@Body(new ZodBody(SelectTenantRequestSchema)) body: SelectTenantRequest) {
    const res = await this.login.selectTenant(body.loginTicket);
    if (res.kind === 'not_a_member')
      throw new ApiException('NOT_A_MEMBER', 'Bukan anggota aktif brand ini');
    if (res.kind !== 'session')
      throw new ApiException('UNAUTHENTICATED', 'Tiket login tidak sah atau kedaluwarsa');
    return encodeResponse(BackofficeSessionSchema, sessionBody(res.session));
  }

  @Get('bo/me')
  @AuthSchemes('backoffice')
  async me(@CurrentBackoffice() p: BackofficePrincipal) {
    const me = await this.profile.get(p);
    if (!me) throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    return encodeResponse(BackofficeMeResponseSchema, me);
  }
}
