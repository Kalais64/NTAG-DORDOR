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
  setPrincipal,
} from './auth.decorators.js';
import type { AuthPrincipal, AuthScheme } from './auth.decorators.js';
import { DEVICE_STATUS_PORT } from './device-status.port.js';
import type { DeviceStatusPort } from './device-status.port.js';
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
 * (CORE_IAM-002); tanpa user (token perangkat) atau tanpa izin → 403 `FORBIDDEN`.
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
    const [rawScheme = '', token = '', ...rest] = (req.headers.authorization ?? '').split(' ');
    const scheme = SCHEME_OF[rawScheme.toLowerCase()];
    if (!scheme || !allowed.includes(scheme) || token === '' || rest.length > 0) {
      throw new ApiException('UNAUTHENTICATED', 'Autentikasi wajib');
    }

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
}
