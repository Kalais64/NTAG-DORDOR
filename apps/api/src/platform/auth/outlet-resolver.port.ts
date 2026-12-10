import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Port resolusi outlet target route backoffice (CORE_IAM-010): didefinisikan di `platform/auth`, diimplementasikan
 * `core-iam` (`OutletResolverAdapter`, pemilik `iam.outlet`). Dibaca di `tx` withTenant konteks token (RLS): outlet
 * tenant lain, id tak dikenal, atau bukan UUID → `null` (404 identik). App gagal start bila port belum terdaftar.
 */
export interface OutletResolverPort {
  resolveOutlet(tx: Tx, outletId: string): Promise<{ id: string } | null>;
}

export const OUTLET_RESOLVER_PORT = Symbol('OUTLET_RESOLVER_PORT');
