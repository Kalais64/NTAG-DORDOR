import { z } from 'zod';

/**
 * Kode izin (CORE_IAM-002): `<prefiks modul>.<aksi>`, prefiks = schema Postgres modul pendaftar (`iam` core-iam,
 * `pos` core-pos, `shift` core-shift, ...). Setiap izin bawaan wajib terdaftar di sini dan di registry modul
 * pemiliknya (API). Daftar izin di respons tetap `string[]` agar izin baru tidak breaking.
 */
export const PERMISSION = {
  // core-iam
  iamPinUnlock: 'iam.pin.unlock',
  /** Baca setiap bagian halaman setelan outlet (CORE_IAM-010 putusan 9 Des); izin tulis milik modul bagian. */
  iamOutletSettingsView: 'iam.outlet.settings.view',
  /** Ubah profil outlet & teks struk (CORE_IAM-009), bawaan Owner. */
  iamOutletManage: 'iam.outlet.manage',
  /** Kelola staf, peran bawaan, outlet, PIN (CORE_IAM-007), bawaan Owner & Manager. */
  iamStaffManage: 'iam.staff.manage',
  // core-catalog
  /** Kelola katalog lewat CSV: ekspor + impor menu/modifier (CORE_CATALOG-002; Owner & Manager, cakupan tenant). */
  catalogManage: 'catalog.manage',
  // core-shift
  shiftOpen: 'shift.open',
  shiftSettingsManage: 'shift.settings.manage',
  // core-pos
  posOrderCreate: 'pos.order.create',
  posPaymentCash: 'pos.payment.cash',
  /** Ubah setelan pajak & service charge outlet (CORE_POS-005; Owner). */
  posSettingsManage: 'pos.settings.manage',
} as const;
export type Permission = (typeof PERMISSION)[keyof typeof PERMISSION];

/** Bentuk kode izin: huruf kecil/angka/garis bawah per segmen, minimal dua segmen (`iam.pin.unlock`). */
export const PermissionCodeSchema = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
