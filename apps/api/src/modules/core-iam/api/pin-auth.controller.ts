import { Body, Controller, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  BackofficeSessionSchema,
  LogoutRequestSchema,
  PinLoginRequestSchema,
  PinLoginResponseSchema,
  RefreshRequestSchema,
  RefreshResponseSchema,
  StaffListResponseSchema,
} from '@seduhin/contracts';
import type { LogoutRequest, PinLoginRequest, RefreshRequest } from '@seduhin/contracts';
import type { FastifyReply } from 'fastify';

import {
  AuthSchemes,
  CurrentAuth,
  CurrentBackoffice,
  TokenService,
} from '../../../platform/auth/index.js';
import type { AuthPrincipal, BackofficePrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { AuthSessions } from '../application/auth-sessions.js';
import { PinLogin } from '../application/pin-login.js';
import { StaffDirectory } from '../application/staff-directory.js';
import { sessionBody } from './backoffice-auth.controller.js';

/**
 * CORE_IAM-001: daftar staf outlet perangkat + login PIN; PLATFORM-005: refresh berotasi + logout (Kunci).
 * Tenant/outlet/perangkat hanya dari token perangkat (AuthGuard), tidak pernah dari body.
 */
@Controller()
export class PinAuthController {
  constructor(
    @Inject(PinLogin) private readonly pinLogin: PinLogin,
    @Inject(StaffDirectory) private readonly staff: StaffDirectory,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuthSessions) private readonly sessions: AuthSessions,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Access token 15 mnt; klaim disalin dari token perangkat terkini (AuthGuard sudah memeriksa `ver`). */
  private access(auth: AuthPrincipal, userId: string) {
    return this.tokens.signAccess({
      sub: userId,
      tid: auth.tenantId,
      oid: auth.outletId,
      did: auth.deviceId,
      ver: auth.ver,
    });
  }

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
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const res = await this.pinLogin.execute(auth.ctx, body.userId, body.pin);
    switch (res.kind) {
      case 'ok': {
        const { token } = await this.access(auth, res.user.id);
        return encodeResponse(PinLoginResponseSchema, {
          accessToken: token,
          expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          refreshToken: res.session.refreshToken,
          refreshExpiresAt: res.session.refreshExpiresAt.toISOString(),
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
      case 'blocked':
        throw new ApiException('PIN_BLOCKED', 'PIN diblokir, minta Manager/Owner membuka');
      case 'rate_limited': {
        // CORE_IAM-002: `Retry-After` (detik, dibulatkan ke atas) selaras dengan `details.retryAt`.
        const wait = Math.ceil((res.retryAt.getTime() - this.clock.now().getTime()) / 1000);
        void reply.header('retry-after', String(Math.max(1, wait)));
        throw new ApiException('RATE_LIMITED', 'Terlalu banyak PIN salah di perangkat ini', {
          retryAt: res.retryAt.toISOString(),
        });
      }
      case 'not_in_outlet':
        throw new ApiException('USER_NOT_IN_OUTLET', 'Staf tidak ditugaskan di outlet ini');
    }
  }

  /**
   * Semua penolakan sesi → 401 umum (alasan di log), dibalas SETELAH pencabutan + audit ter-commit. Tanpa header
   * `Device` = sesi backoffice (CORE_IAM-005): refresh token JWT di body diverifikasi AuthGuard.
   */
  @Post('auth/refresh')
  @HttpCode(200)
  @AuthSchemes('device', 'backoffice_refresh')
  async refresh(
    @CurrentAuth(true) device: AuthPrincipal | undefined,
    @CurrentBackoffice(true) bo: BackofficePrincipal | undefined,
    @Body(new ZodBody(RefreshRequestSchema)) body: RefreshRequest,
  ) {
    if (bo) {
      const r = await this.sessions.refreshBackoffice(bo, body.refreshToken);
      if (r.kind !== 'ok')
        throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
      const accessToken = await this.tokens.signBackofficeAccess({
        sub: r.userId,
        tid: bo.tenantId,
        aid: bo.accountId,
      });
      return encodeResponse(BackofficeSessionSchema, sessionBody({ ...r.session, accessToken }));
    }
    if (!device) throw new ApiException('UNAUTHENTICATED', 'Autentikasi wajib');
    const auth = device;
    const res = await this.sessions.refresh(auth.ctx, body.refreshToken);
    if (res.kind !== 'ok') {
      throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    }
    const { token } = await this.access(auth, res.userId);
    return encodeResponse(RefreshResponseSchema, {
      accessToken: token,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: res.session.refreshToken,
      refreshExpiresAt: res.session.refreshExpiresAt.toISOString(),
    });
  }

  /** Tombol Kunci / Keluar backoffice: family dicabut; idempoten (token tak dikenal tetap 204). */
  @Post('auth/logout')
  @HttpCode(204)
  @AuthSchemes('device', 'backoffice_refresh')
  async logout(
    @CurrentAuth(true) device: AuthPrincipal | undefined,
    @CurrentBackoffice(true) bo: BackofficePrincipal | undefined,
    @Body(new ZodBody(LogoutRequestSchema)) body: LogoutRequest,
  ): Promise<void> {
    if (bo) await this.sessions.logoutBackoffice(bo, body.refreshToken);
    else if (device) await this.sessions.logout(device.ctx, body.refreshToken);
  }
}
