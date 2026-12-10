import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Port izin (CORE_IAM-002, diperluas CORE_IAM-010): didefinisikan di `platform/auth`, diimplementasikan `core-iam`
 * (`PermissionAdapter`), pola sama dengan `UserStatusPort`. Guard memanggilnya setelah user lolos cek status, di `tx`
 * yang sama (izin tidak disimpan di token, dibaca ulang per request). App gagal start bila port belum terdaftar.
 * Kode izin yang tidak terdaftar di registry → galat (500, fail-closed).
 */
export interface PermissionPort {
  /** Peran efektif user di outlet memegang SEMUA izin `permissions`. */
  hasAll(
    tx: Tx,
    userId: string,
    outletId: string,
    permissions: readonly string[],
  ): Promise<boolean>;
  /**
   * `@PermissionScope({scope:'tenant'})`: peran penugasan **semua outlet** (`outlet_id` kosong) memegang SEMUA izin dan
   * tidak ada penugasan khusus outlet yang mempersempitnya. Tidak pernah diturunkan dari izin di satu outlet
   * (ADR-002 Adendum 3 Am. 1, alternatif iv ditolak).
   */
  hasAllTenantWide(tx: Tx, userId: string, permissions: readonly string[]): Promise<boolean>;
  /**
   * `@PermissionScope({scope:'any_outlet'})`: ada ≥1 outlet tenant yang peran efektif user di outlet itu memegang SEMUA
   * izin (di outlet yang SAMA, bukan tersebar). Use case wajib mempersempit per sasaran (`CoreIam.permittedOutlets`).
   */
  hasAllAnyOutlet(tx: Tx, userId: string, permissions: readonly string[]): Promise<boolean>;
}

export const PERMISSION_PORT = Symbol('PERMISSION_PORT');
