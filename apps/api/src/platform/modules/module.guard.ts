import { Inject, Injectable, SetMetadata } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ModuleCode } from '@seduhin/contracts';

import { principalOf } from '../auth/auth.decorators.js';
import { ApiException } from '../http/api-exception.js';
import { TenantDb } from '../tenancy/with-tenant.js';
import { ModuleStatus } from './module-status.js';

const REQUIRES_MODULE = 'seduhin:requires-module';
type OptionalModule = Extract<ModuleCode, `MOD_${string}`>;

/** Endpoint modul opsional: ditolak 403 `MODULE_INACTIVE` bila modul nonaktif di outlet token. */
export const RequiresModule = (code: OptionalModule) => SetMetadata(REQUIRES_MODULE, code);

/**
 * Guard global SETELAH AuthGuard (PLATFORM-009): outlet dari principal token (Fase 1: token POS/perangkat ber-`oid`).
 * Berjalan sebelum interceptor idempotensi dan controller: penolakan tanpa efek dan tanpa `idempotency_record`.
 */
@Injectable()
export class ModuleGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(ModuleStatus) private readonly status: ModuleStatus,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const code = this.reflector.getAllAndOverride<OptionalModule | undefined>(REQUIRES_MODULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (code === undefined) return true;
    const p = principalOf(context.switchToHttp().getRequest<object>());
    if (!p) throw new Error('@RequiresModule dipakai di route tanpa autentikasi');
    if (!(await this.status.isEnabledCached(this.db, p.ctx, p.outletId, code)))
      throw new ApiException('MODULE_INACTIVE', `Modul ${code} tidak aktif di outlet ini`);
    return true;
  }
}
