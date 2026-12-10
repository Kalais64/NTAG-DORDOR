import type { Tx } from '../tenancy/with-tenant.js';

/** `active` = user aktif dan ditugaskan ke outlet token (atau semua outlet); selain itu `inactive` (401). */
export type UserStatus = 'active' | 'inactive';

/**
 * Port status user (CORE_IAM-003): didefinisikan di `platform/auth`, diimplementasikan `core-iam`
 * (`UserStatusAdapter`, didaftarkan di `core-iam.module.ts`), pola sama dengan `DeviceStatusPort`.
 * AuthGuard memanggilnya untuk setiap request ber-skema `Bearer` (punya `sub`) setelah perangkat lolos, di `tx`
 * yang sama (tambahan satu query, tanpa cache: penonaktifan berlaku di request berikutnya).
 * App gagal start bila port belum terdaftar.
 */
export interface UserStatusPort {
  /** `outletId` kosong = sesi backoffice (CORE_IAM-005): status `active` saja; izin dicek `BackofficeAuthorizer` (`@PermissionScope`, CORE_IAM-010). */
  check(tx: Tx, userId: string, outletId?: string): Promise<UserStatus>;
}

export const USER_STATUS_PORT = Symbol('USER_STATUS_PORT');
