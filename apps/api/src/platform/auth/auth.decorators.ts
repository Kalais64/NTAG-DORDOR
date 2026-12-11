import { SetMetadata, createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';

import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * `bearer` = access token PIN POS; `backoffice` = `Bearer` access token backoffice (CORE_IAM-005);
 * `backoffice_refresh` = tanpa header `Authorization`, refresh token backoffice (JWT) di body (`/auth/refresh|logout`).
 * `anonymous` = tanpa header `Authorization` → lolos TANPA principal/konteks tenant (bukti ada di body bertanda tangan, mis.
 * `changeTicket` CORE_IAM-006); header ada → diverifikasi skema lain route itu. Tidak boleh bersama `@RequiresPermission`.
 */
export type AuthScheme = 'device' | 'bearer' | 'backoffice' | 'backoffice_refresh' | 'anonymous';

/** Identitas request yang lolos AuthGuard (dari token, tidak pernah dari input). */
export interface AuthPrincipal {
  scheme: AuthScheme;
  ctx: TenantContext;
  tenantId: string;
  outletId: string;
  deviceId: string;
  /** `token_version` perangkat saat token diterbitkan. */
  ver: number;
  /** Hanya untuk access token PIN. */
  userId?: string;
  /** `exp` access token PIN (detik epoch); stream SSE ditutup saat itu. Token perangkat tanpa `exp`. */
  expiresAt?: number;
}

/** Identitas sesi backoffice (CORE_IAM-005), dari access token (`userId`) atau refresh token (`familyId`). */
export interface BackofficePrincipal {
  ctx: TenantContext;
  tenantId: string;
  accountId: string;
  userId?: string;
  familyId?: string;
}

export const AUTH_SCHEMES = 'seduhin:auth-schemes';
export const PUBLIC_ROUTE = 'seduhin:public';

/** Skema `Authorization` yang diterima route. Default tanpa dekorator: `Bearer` (access token PIN) saja. */
export const AuthSchemes = (...schemes: [AuthScheme, ...AuthScheme[]]) =>
  SetMetadata(AUTH_SCHEMES, schemes);

/** Route tanpa autentikasi (mis. `/health`). */
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);

export const REQUIRED_PERMISSIONS = 'seduhin:required-permissions';

/**
 * Route hanya untuk user yang peran efektifnya memegang SEMUA izin ini (CORE_IAM-002); selain itu 403 `FORBIDDEN`.
 * Token PIN: outlet token. Route backoffice: wajib `@PermissionScope` (CORE_IAM-010). Token perangkat selalu 403.
 */
export const RequiresPermission = (...permissions: [string, ...string[]]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

const principals = new WeakMap<object, AuthPrincipal>();
const backoffice = new WeakMap<object, BackofficePrincipal>();

declare const resolved: unique symbol;
/** Outlet dari path yang lolos RLS + `@RequiresModule` + izin (CORE_IAM-010); hanya dibuat `BackofficeAuthorizer`. */
export type ResolvedOutlet = { readonly id: string } & { readonly [resolved]: true };
const outlets = new WeakMap<object, ResolvedOutlet>();

export function setResolvedOutlet(req: object, id: string): void {
  outlets.set(req, { id } as ResolvedOutlet);
}

/** Outlet target request backoffice ber-`{scope:'outlet'}` yang sudah diotorisasi (mis. ModuleGuard, `@CurrentOutlet`). */
export function resolvedOutletOf(req: object): ResolvedOutlet | undefined {
  return outlets.get(req);
}

export function setPrincipal(req: object, p: AuthPrincipal): void {
  principals.set(req, p);
}

/** Principal request (guard lain setelah AuthGuard, mis. ModuleGuard); `undefined` = route publik. */
export function principalOf(req: object): AuthPrincipal | undefined {
  return principals.get(req);
}

export function setBackofficePrincipal(req: object, p: BackofficePrincipal): void {
  backoffice.set(req, p);
}

/**
 * Principal request ini; route tanpa AuthGuard (Public) → galat konfigurasi. `@CurrentAuth(true)` = opsional (route
 * yang juga menerima skema backoffice).
 */
export const CurrentAuth = createParamDecorator(
  (optional: boolean | undefined, ctx: ExecutionContext): AuthPrincipal | undefined => {
    const p = principals.get(ctx.switchToHttp().getRequest<object>());
    if (!p && optional !== true) throw new Error('@CurrentAuth dipakai di route tanpa autentikasi');
    return p;
  },
);

/** Principal backoffice; `@CurrentBackoffice(true)` = opsional. */
export const CurrentBackoffice = createParamDecorator(
  (optional: boolean | undefined, ctx: ExecutionContext): BackofficePrincipal | undefined => {
    const p = backoffice.get(ctx.switchToHttp().getRequest<object>());
    if (!p && optional !== true) throw new Error('@CurrentBackoffice tanpa sesi backoffice');
    return p;
  },
);
