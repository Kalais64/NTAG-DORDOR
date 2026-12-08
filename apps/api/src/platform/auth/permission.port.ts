import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Port izin (CORE_IAM-002): didefinisikan di `platform/auth`, diimplementasikan `core-iam` (`PermissionAdapter`),
 * pola sama dengan `UserStatusPort`. AuthGuard memanggilnya untuk route ber-`@RequiresPermission` setelah user lolos
 * cek status, di `tx` yang sama (izin tidak disimpan di token, dibaca ulang per request). App gagal start bila port
 * belum terdaftar.
 */
export interface PermissionPort {
  /** Peran efektif user di outlet memegang SEMUA izin `permissions`. */
  hasAll(
    tx: Tx,
    userId: string,
    outletId: string,
    permissions: readonly string[],
  ): Promise<boolean>;
}

export const PERMISSION_PORT = Symbol('PERMISSION_PORT');
