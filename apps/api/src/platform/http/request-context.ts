import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * Konteks tenant per request, diisi hanya oleh AuthGuard (dari token). Disimpan di WeakMap berkunci objek request,
 * bukan properti request, sehingga tidak bisa diisi dari header/body/query.
 */
const tenants = new WeakMap<object, TenantContext>();

export function setRequestTenant(req: object, ctx: TenantContext): void {
  tenants.set(req, ctx);
}

export function requestTenant(req: object): TenantContext | undefined {
  return tenants.get(req);
}
