import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTH_SCHEME } from '@seduhin/contracts';
import type { FastifyRequest } from 'fastify';

import { ApiException } from '../http/api-exception.js';
import { setRequestTenant } from '../http/request-context.js';
import { mintTenantContext } from '../tenancy/tenant-context.js';
import { AUTH_SCHEMES, PUBLIC_ROUTE, setPrincipal } from './auth.decorators.js';
import type { AuthPrincipal, AuthScheme } from './auth.decorators.js';
import { DEVICE_STATUS_PORT } from './device-status.port.js';
import type { DeviceStatusPort } from './device-status.port.js';
import { TokenService } from './tokens.js';

const SCHEME_OF: Record<string, AuthScheme> = {
  [AUTH_SCHEME.device.toLowerCase()]: 'device',
  [AUTH_SCHEME.bearer.toLowerCase()]: 'bearer',
};

/**
 * AuthGuard global (ARCHITECTURE §5): satu-satunya sumber `TenantContext` request, dari token yang diverifikasi.
 * Status perangkat dicek di SETIAP request (token perangkat maupun access token PIN) lewat `DeviceStatusPort`,
 * jadi perangkat dicabut / `ver` usang ditolak tanpa menunggu access token kedaluwarsa.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(DEVICE_STATUS_PORT) private readonly devices: DeviceStatusPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;
    const allowed = this.reflector.getAllAndOverride<AuthScheme[] | undefined>(
      AUTH_SCHEMES,
      targets,
    ) ?? ['bearer'];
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
    const status = await this.devices.check(ctx, claims.did, claims.ver);
    if (status === 'revoked') throw new ApiException('DEVICE_REVOKED', 'Perangkat dicabut');
    if (status === 'stale')
      throw new ApiException('DEVICE_INVALID', 'Token perangkat tidak berlaku');

    const principal: AuthPrincipal = {
      scheme,
      ctx,
      tenantId: claims.tid,
      outletId: claims.oid,
      deviceId: claims.did,
      ver: claims.ver,
      userId,
    };
    setPrincipal(req, principal);
    setRequestTenant(req, ctx);
    return true;
  }
}
