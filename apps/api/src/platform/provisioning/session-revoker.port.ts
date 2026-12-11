import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Pencabut sesi backoffice untuk `account:reset-password` (CORE_IAM-008), diimplementasikan core-iam
 * (`SessionRevokerAdapter`; platform tidak mengimpor modul). Dipakai di transaksi `withTenant(forOperator)`.
 * Urutan kunci global = family (terurut `family_id`) → baris akun → grant login (ganti sandi sukarela CORE_IAM-006, login
 * 0025/0032): `lockTenantBackoffice` dipanggil SEBELUM fungsi reset mengunci baris akun, karena user sasaran baru diketahui sesudahnya.
 */
export interface SessionRevokerPort {
  /** Kunci semua family backoffice yang belum dicabut di tenant `tx`, terurut `family_id`. */
  lockTenantBackoffice(tx: Tx, tenantId: string): Promise<void>;
  /** Cabut semua family backoffice user di tenant `tx` (kunci terurut lebih dulu). RLS membatasi ke tenant `tx`. */
  revokeBackofficeSessions(tx: Tx, tenantId: string, userId: string): Promise<{ revoked: number }>;
}
