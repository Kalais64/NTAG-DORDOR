import { Inject, Injectable, Logger, SetMetadata, createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ModuleCode } from '@seduhin/contracts';
import type { FastifyRequest } from 'fastify';

import { ApiException } from '../http/api-exception.js';
import { ModuleStatus } from '../modules/module-status.js';
import { REQUIRES_MODULE } from '../modules/module.guard.js';
import type { Tx } from '../tenancy/with-tenant.js';
import { REQUIRED_PERMISSIONS, resolvedOutletOf, setResolvedOutlet } from './auth.decorators.js';
import type { ResolvedOutlet } from './auth.decorators.js';
import { OUTLET_RESOLVER_PORT } from './outlet-resolver.port.js';
import type { OutletResolverPort } from './outlet-resolver.port.js';
import { PERMISSION_PORT } from './permission.port.js';
import type { PermissionPort } from './permission.port.js';

/** Cakupan izin route backoffice (CORE_IAM-010): outlet target dari path, bukan token/body/query/header. */
export type PermissionScopeSpec =
  { scope: 'outlet'; outletParam: string } | { scope: 'tenant' } | { scope: 'any_outlet' };

export const PERMISSION_SCOPE = 'seduhin:permission-scope';

/** Wajib berpasangan dengan `@RequiresPermission` pada route backoffice (dipindai `route-metadata.test.ts`). */
export const PermissionScope = (spec: PermissionScopeSpec) => SetMetadata(PERMISSION_SCOPE, spec);

export type { ResolvedOutlet };

/** Outlet target route `{scope:'outlet'}`; handler tidak membaca ulang `outletId` mentah dari path/body. */
export const CurrentOutlet = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ResolvedOutlet => {
    const o = resolvedOutletOf(ctx.switchToHttp().getRequest<object>());
    if (!o) throw new Error("@CurrentOutlet tanpa @PermissionScope({scope:'outlet'}) yang lolos");
    return o;
  },
);

const SCOPES = new Set(['outlet', 'tenant', 'any_outlet']);
export function isPermissionScope(v: unknown): v is PermissionScopeSpec {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as { scope?: unknown; outletParam?: unknown };
  if (typeof s.scope !== 'string' || !SCOPES.has(s.scope)) return false;
  return s.scope !== 'outlet' || (typeof s.outletParam === 'string' && s.outletParam !== '');
}

/**
 * Otorisasi route backoffice (CORE_IAM-010, ADR-002 Adendum 3 Am. 1 butir 4). Dipanggil guard sesi backoffice di
 * `tx` withTenant konteks token, setelah user `active`, tanpa cache. Urutan: cakupan sah (fail-closed 403) →
 * `resolveOutlet` (tak terlihat → 404) → `@RequiresModule` atas outlet itu (403 `MODULE_INACTIVE`) → `PermissionPort`
 * sesuai cakupan (403 `FORBIDDEN`). `platform/` hanya memakai port; implementasi di `core-iam/infra`.
 */
@Injectable()
export class BackofficeAuthorizer {
  private readonly logger = new Logger('Authz');

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PERMISSION_PORT) private readonly permissions: PermissionPort,
    @Inject(OUTLET_RESOLVER_PORT) private readonly outlets: OutletResolverPort,
    @Inject(ModuleStatus) private readonly modules: ModuleStatus,
  ) {}

  async authorize(tx: Tx, context: ExecutionContext, userId: string): Promise<void> {
    const targets = [context.getHandler(), context.getClass()];
    const r = this.reflector;
    const perms = r.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [];
    const spec = r.getAllAndOverride<unknown>(PERMISSION_SCOPE, targets);
    const module = r.getAllAndOverride<ModuleCode | undefined>(REQUIRES_MODULE, targets);
    if (perms.length === 0 && spec === undefined && module === undefined) return;

    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const deny = (reason: string, outletId?: string): never => {
      this.logger.warn(
        `authz.denied user=${userId} perm=${perms.join(',')} outlet=${outletId ?? '-'} ` +
          `route=${req.method} ${req.routeOptions.url ?? '?'} reason=${reason}`,
      );
      throw new ApiException('FORBIDDEN', 'Tidak berizin untuk aksi ini');
    };
    // Fail-closed: cakupan tidak sah, cakupan tanpa izin, atau modul tanpa outlet path = salah konfigurasi.
    if (!isPermissionScope(spec) || perms.length === 0) return deny('cakupan tidak sah');
    if (module !== undefined && spec.scope !== 'outlet') return deny('modul tanpa outlet');

    if (spec.scope === 'tenant') {
      if (!(await this.permissions.hasAllTenantWide(tx, userId, perms))) deny('tenant');
      return;
    }
    if (spec.scope === 'any_outlet') {
      if (!(await this.permissions.hasAllAnyOutlet(tx, userId, perms))) deny('any_outlet');
      return;
    }
    const raw = (req.params as Record<string, unknown> | undefined)?.[spec.outletParam];
    if (typeof raw !== 'string') return deny('outletParam tidak ada di path');
    const outlet = await this.outlets.resolveOutlet(tx, raw);
    if (!outlet) throw new ApiException('NOT_FOUND', 'Outlet tidak ditemukan');
    if (module !== undefined && !(await this.modules.isEnabled(tx, outlet.id, module)))
      throw new ApiException('MODULE_INACTIVE', `Modul ${module} tidak aktif di outlet ini`);
    if (!(await this.permissions.hasAll(tx, userId, outlet.id, perms))) deny('outlet', outlet.id);
    setResolvedOutlet(req, outlet.id);
  }
}
