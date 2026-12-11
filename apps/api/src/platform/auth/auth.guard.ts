import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTH_SCHEME } from '@seduhin/contracts';
import type { FastifyRequest } from 'fastify';

import { ApiException } from '../http/api-exception.js';
import { setRequestTenant } from '../http/request-context.js';
import { mintTenantContext } from '../tenancy/tenant-context.js';
import { TenantDb } from '../tenancy/with-tenant.js';
import {
  AUTH_SCHEMES,
  PUBLIC_ROUTE,
  REQUIRED_PERMISSIONS,
  setBackofficePrincipal,
  setPrincipal,
} from './auth.decorators.js';
import type { AuthPrincipal, AuthScheme } from './auth.decorators.js';
import { DEVICE_STATUS_PORT } from './device-status.port.js';
import type { DeviceStatusPort } from './device-status.port.js';
import { BackofficeAuthorizer } from './permission-scope.js';
import { PERMISSION_PORT } from './permission.port.js';
import type { PermissionPort } from './permission.port.js';
import { TokenService } from './tokens.js';
import { USER_STATUS_PORT } from './user-status.port.js';
import type { UserStatus, UserStatusPort } from './user-status.port.js';

const SCHEME_OF: Record<string, AuthScheme> = {
  [AUTH_SCHEME.device.toLowerCase()]: 'device',
  [AUTH_SCHEME.bearer.toLowerCase()]: 'bearer',
};

/**
 * AuthGuard global (ARCHITECTURE §5): satu-satunya sumber `TenantContext` request, dari token yang diverifikasi.
 * Status perangkat dicek di SETIAP request (token perangkat maupun access token PIN) lewat `DeviceStatusPort`;
 * request `Bearer` juga mengecek status + penugasan outlet user lewat `UserStatusPort` (CORE_IAM-003). Keduanya
 * dalam SATU transaksi `withTenant` konteks token, tanpa cache: perangkat dicabut / `ver` usang / staf nonaktif /
 * dicabut dari outlet ditolak di request berikutnya, tanpa menunggu access token kedaluwarsa.
 * Route ber-`@RequiresPermission` juga mengecek izin peran efektif user lewat `PermissionPort` di transaksi yang sama
 * (CORE_IAM-002); tanpa user (token perangkat) atau tanpa izin → 403 `FORBIDDEN`. Route backoffice: otorisasi
 * `BackofficeAuthorizer` (`@PermissionScope`, outlet dari path) di transaksi cek status user (CORE_IAM-010).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(DEVICE_STATUS_PORT) private readonly devices: DeviceStatusPort,
    @Inject(USER_STATUS_PORT) private readonly users: UserStatusPort,
    @Inject(PERMISSION_PORT) private readonly permissions: PermissionPort,
    @Inject(BackofficeAuthorizer) private readonly authz: BackofficeAuthorizer,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;
    const allowed = this.reflector.getAllAndOverride<AuthScheme[] | undefined>(
      AUTH_SCHEMES,
      targets,
    ) ?? ['bearer'];
    const required =
      this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [];
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    // Refresh token backoffice / anonim tidak membawa user: `@RequiresPermission` di route itu = salah konfigurasi (fail closed).
    if (
      (allowed.includes('backoffice_refresh') || allowed.includes('anonymous')) &&
      required.length > 0
    ) {
      throw new ApiException('FORBIDDEN', 'Tidak berizin untuk aksi ini');
    }
    if (req.headers.authorization === undefined && allowed.includes('backoffice_refresh')) {
      return this.backofficeRefresh(req);
    }
    if (req.headers.authorization === undefined && allowed.includes('anonymous')) return true;
    const [rawScheme = '', token = '', ...rest] = (req.headers.authorization ?? '').split(' ');
    const header = SCHEME_OF[rawScheme.toLowerCase()];
    const scheme = header === 'bearer' && allowed.includes('backoffice') ? 'backoffice' : header;
    if (!scheme || !allowed.includes(scheme) || token === '' || rest.length > 0) {
      throw new ApiException('UNAUTHENTICATED', 'Autentikasi wajib');
    }
    if (scheme === 'backoffice') return this.backoffice(context, req, token);

    const claims =
      scheme === 'device'
        ? await this.tokens.verifyDevice(token)
        : await this.tokens.verifyAccess(token);
    if (!claims) {
      throw scheme === 'device'
        ? new ApiException('DEVICE_INVALID', 'Token perangkat tidak sah')
        : new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    }
    const userId = 'sub' in claims ? claims.sub : undefined;
    const ctx = mintTenantContext({
      tenantId: claims.tid,
      outletId: claims.oid,
      deviceId: claims.did,
      userId,
    });
    // Status dibaca di transaksi, galat dilempar sesudahnya (pembaruan `last_seen_at` perangkat tetap tersimpan).
    const { device, user, permitted } = await this.db.withTenant(ctx, async (tx) => {
      const d = await this.devices.check(tx, claims.did, claims.ver, claims.oid);
      const u: UserStatus | undefined =
        d === 'active' && userId !== undefined
          ? await this.users.check(tx, userId, claims.oid)
          : undefined;
      const p =
        required.length === 0 ||
        (u === 'active' &&
          userId !== undefined &&
          (await this.permissions.hasAll(tx, userId, claims.oid, required)));
      return { device: d, user: u, permitted: p };
    });
    if (device === 'revoked') throw new ApiException('DEVICE_REVOKED', 'Perangkat dicabut');
    if (device === 'stale')
      throw new ApiException('DEVICE_INVALID', 'Token perangkat tidak berlaku');
    // Pesan umum (alasan hanya di log adapter): FE kembali ke daftar staf.
    if (user === 'inactive')
      throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    if (!permitted) throw new ApiException('FORBIDDEN', 'Tidak berizin untuk aksi ini');

    const principal: AuthPrincipal = {
      scheme,
      ctx,
      tenantId: claims.tid,
      outletId: claims.oid,
      deviceId: claims.did,
      ver: claims.ver,
      userId,
      expiresAt: 'exp' in claims ? claims.exp : undefined,
    };
    setPrincipal(req, principal);
    setRequestTenant(req, ctx);
    return true;
  }

  /**
   * CORE_IAM-005: access token backoffice; tanpa outlet/perangkat, user harus `active` (UserStatusPort tanpa outlet).
   * CORE_IAM-010: lalu `BackofficeAuthorizer` di `tx` yang sama (404 / 403 `MODULE_INACTIVE` / 403 `FORBIDDEN`).
   */
  private async backoffice(
    context: ExecutionContext,
    req: FastifyRequest,
    token: string,
  ): Promise<boolean> {
    const claims = await this.tokens.verifyBackofficeAccess(token);
    if (!claims) throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    const ctx = mintTenantContext({ tenantId: claims.tid, userId: claims.sub });
    const user = await this.db.withTenant(ctx, async (tx) => {
      const u = await this.users.check(tx, claims.sub);
      if (u === 'active') await this.authz.authorize(tx, context, claims.sub);
      return u;
    });
    if (user === 'inactive')
      throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    const p = { ctx, tenantId: claims.tid, accountId: claims.aid, userId: claims.sub };
    setBackofficePrincipal(req, p);
    setRequestTenant(req, ctx);
    return true;
  }

  /** Refresh/logout backoffice: tenant dari refresh token JWT bertanda tangan server di body (bukan dari input bebas). */
  private async backofficeRefresh(req: FastifyRequest): Promise<boolean> {
    const raw = (req.body as { refreshToken?: unknown } | undefined)?.refreshToken;
    const claims =
      typeof raw === 'string' ? await this.tokens.verifyBackofficeRefresh(raw) : undefined;
    if (!claims) throw new ApiException('UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa');
    const ctx = mintTenantContext({ tenantId: claims.tid });
    setBackofficePrincipal(req, {
      ctx,
      tenantId: claims.tid,
      accountId: claims.aid,
      familyId: claims.sid,
    });
    setRequestTenant(req, ctx);
    return true;
  }
}
