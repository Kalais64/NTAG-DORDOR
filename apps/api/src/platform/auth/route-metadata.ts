import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';

import { REQUIRES_MODULE } from '../modules/module.guard.js';
import { AUTH_SCHEMES, REQUIRED_PERMISSIONS } from './auth.decorators.js';
import { isPermissionScope, PERMISSION_SCOPE } from './permission-scope.js';

type Ctor = abstract new (...args: never[]) => unknown;
type Fn = (...args: unknown[]) => unknown;

export interface RouteInfo {
  /** `Controller#method` */
  name: string;
  /** HTTP method uppercase (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, ...). */
  method: string;
  path: string;
  schemes: readonly string[];
  permissions: readonly string[];
  scope: unknown;
  module: unknown;
}

const methodName = (raw: unknown): string => {
  if (typeof raw === 'number') {
    const name = RequestMethod[raw];
    return typeof name === 'string' ? name : `UNKNOWN(${String(raw)})`;
  }
  return typeof raw === 'string' ? raw.toUpperCase() : 'UNKNOWN';
};

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const join = (...parts: unknown[]) =>
  `/${parts
    .map((p) => (typeof p === 'string' ? p : ''))
    .join('/')
    .split('/')
    .filter((s) => s !== '')
    .join('/')}`;

/** Controller semua modul yang dapat dicapai dari modul akar (kelas `@Module` atau `DynamicModule`), tanpa instansiasi. */
export function collectControllers(root: unknown): Ctor[] {
  const seen = new Set<unknown>();
  const out = new Set<Ctor>();
  const visit = (m: unknown): void => {
    if (m === null || m === undefined || seen.has(m)) return;
    seen.add(m);
    let controllers: unknown;
    let imports: unknown;
    if (typeof m === 'function') {
      controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m);
      imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, m);
    } else if (typeof m === 'object') {
      ({ controllers, imports } = m as { controllers?: unknown; imports?: unknown });
      visit((m as { module?: unknown }).module);
    }
    for (const c of asArray(controllers)) out.add(c as Ctor);
    for (const i of asArray(imports)) visit(i);
  };
  visit(root);
  return [...out];
}

/** Metadata otorisasi tiap route (handler menimpa kelas, sama seperti `Reflector.getAllAndOverride`). */
export function collectRoutes(controllers: readonly Ctor[]): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const ctrl of controllers) {
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key] as Fn;
      if (key === 'constructor' || typeof handler !== 'function') continue;
      const rawMethod: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
      if (rawMethod === undefined) continue;
      const method = methodName(rawMethod);
      const meta = (k: string): unknown =>
        Reflect.getMetadata(k, handler) ?? Reflect.getMetadata(k, ctrl);
      for (const base of asArray(Reflect.getMetadata(PATH_METADATA, ctrl) ?? ''))
        for (const sub of asArray(Reflect.getMetadata(PATH_METADATA, handler)))
          routes.push({
            name: `${ctrl.name}#${key}`,
            method,
            path: join(base, sub),
            schemes: (meta(AUTH_SCHEMES) as string[] | undefined) ?? ['bearer'],
            permissions: (meta(REQUIRED_PERMISSIONS) as string[] | undefined) ?? [],
            scope: meta(PERMISSION_SCOPE),
            module: meta(REQUIRES_MODULE),
          });
    }
  }
  return routes;
}

/**
 * Pemindai fail-closed CORE_IAM-010 (ADR-002 Adendum 3 Am. 1 butir 4): daftar pelanggaran (kosong = lolos).
 * Route backoffice ber-`@RequiresPermission` wajib ber-`@PermissionScope` sah; `@PermissionScope` wajib berpasangan
 * dengan `@RequiresPermission` dan hanya di route backoffice; `outletParam` wajib ada di path; `@RequiresModule` di
 * route backoffice wajib cakupan `outlet` (modul dievaluasi atas outlet path); skema `anonymous` tidak boleh
 * ber-`@RequiresPermission`/`@PermissionScope`/`@RequiresModule` (QA-I006-03).
 */
export function routePermissionViolations(routes: readonly RouteInfo[]): string[] {
  const v: string[] = [];
  for (const r of routes) {
    const at = `${r.name} (${r.path})`;
    const backoffice = r.schemes.some((s) => s.startsWith('backoffice'));
    const anonymous = r.schemes.includes('anonymous');
    const hasScope = r.scope !== undefined;
    if (anonymous && (r.permissions.length > 0 || hasScope || r.module !== undefined))
      v.push(
        `${at}: skema anonymous tidak boleh ber-@RequiresPermission/@PermissionScope/@RequiresModule`,
      );
    if (hasScope && r.permissions.length === 0)
      v.push(`${at}: @PermissionScope tanpa @RequiresPermission`);
    if (hasScope && !isPermissionScope(r.scope)) v.push(`${at}: @PermissionScope tidak sah`);
    if (hasScope && !backoffice) v.push(`${at}: @PermissionScope di route non-backoffice`);
    if (backoffice && r.permissions.length > 0 && !hasScope)
      v.push(`${at}: route backoffice + @RequiresPermission tanpa @PermissionScope`);
    if (
      backoffice &&
      r.module !== undefined &&
      !(isPermissionScope(r.scope) && r.scope.scope === 'outlet')
    )
      v.push(`${at}: @RequiresModule di route backoffice tanpa cakupan outlet`);
    if (isPermissionScope(r.scope) && r.scope.scope === 'outlet') {
      const param = `:${r.scope.outletParam}`;
      if (!r.path.split('/').includes(param))
        v.push(`${at}: outletParam ${param} tidak ada di path`);
    }
  }
  return v;
}

/** Allowlist statis route berskema `anonymous` (QA-I006-03): hanya route dengan bukti bertanda tangan di body. */
export const ANONYMOUS_ROUTE_ALLOWLIST: readonly string[] = [
  'PasswordChangeController#post (/auth/password/change)',
];

/** Pagar allowlist statis skema `anonymous`: setiap route `anonymous` di luar allowlist → pelanggaran. */
export function anonymousRouteViolations(
  routes: readonly RouteInfo[],
  allowlist: readonly string[] = ANONYMOUS_ROUTE_ALLOWLIST,
): string[] {
  const allowed = new Set(allowlist);
  return routes
    .filter((r) => r.schemes.includes('anonymous'))
    .map((r) => `${r.name} (${r.path})`)
    .filter((at) => !allowed.has(at))
    .map((at) => `${at}: skema anonymous di luar allowlist`);
}

/** Pagar CORS: setiap HTTP method rute terdaftar wajib ada di daftar `allowedMethods` CORS API. */
export function routeCorsMethodViolations(
  routes: readonly RouteInfo[],
  allowedMethods: readonly string[],
): string[] {
  const allowed = new Set(allowedMethods.map((m) => m.toUpperCase()));
  return routes
    .filter((r) => !allowed.has(r.method.toUpperCase()))
    .map((r) => `${r.name} (${r.method} ${r.path}): method tidak diizinkan oleh CORS`);
}
