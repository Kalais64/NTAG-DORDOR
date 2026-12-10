import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  BACKOFFICE_LOGIN_FAILED_MESSAGE,
  BackofficeLoginResponseSchema,
  PasswordChangeRequestSchema,
  PasswordPolicyResponseSchema,
} from '@seduhin/contracts';
import type { PasswordChangeRequest } from '@seduhin/contracts';
import type { FastifyRequest } from 'fastify';

import { AuthSchemes, CurrentBackoffice, Public } from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { PasswordChange } from '../application/password-change.js';
import { sessionBody } from './backoffice-auth.controller.js';

/**
 * CORE_IAM-006: `POST /auth/password/change` (mode wajib tanpa `Authorization` + `changeTicket`; mode sukarela
 * `Bearer` backoffice) dan `GET /auth/password-policy` (publik). Akun hanya dari tiket/token bertanda tangan, bukan body.
 */
@Controller()
export class PasswordChangeController {
  constructor(@Inject(PasswordChange) private readonly change: PasswordChange) {}

  @Get('auth/password-policy')
  @Public()
  async policy() {
    return encodeResponse(PasswordPolicyResponseSchema, await this.change.policy());
  }

  @Post('auth/password/change')
  @HttpCode(200)
  @AuthSchemes('backoffice', 'anonymous')
  async post(
    @Body(new ZodBody(PasswordChangeRequestSchema)) body: PasswordChangeRequest,
    @CurrentBackoffice(true) p: BackofficePrincipal | undefined,
    @Req() req: FastifyRequest,
  ) {
    const { changeTicket, currentPassword: cur, newPassword: next } = body;
    const res =
      changeTicket !== undefined
        ? await this.change.forced(changeTicket, cur, next)
        : p
          ? await this.change.voluntary(p, cur, next, { ip: req.ip, requestId: req.id })
          : ({ kind: 'unauthenticated' } as const);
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
      case 'policy':
        throw new ApiException('PASSWORD_POLICY', 'Kata sandi baru belum memenuhi kebijakan', {
          reasons: res.reasons,
          ...(res.changeTicket === undefined ? {} : { changeTicket: res.changeTicket }),
        });
      case 'no_active_membership':
        throw new ApiException('NO_ACTIVE_MEMBERSHIP', 'Akun tidak punya keanggotaan aktif');
      case 'login_failed':
        throw new ApiException('LOGIN_FAILED', BACKOFFICE_LOGIN_FAILED_MESSAGE);
      case 'unauthenticated':
        throw new ApiException('UNAUTHENTICATED', 'Tiket atau sesi tidak sah atau kedaluwarsa');
    }
  }
}
