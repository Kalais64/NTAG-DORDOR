import type { ApiErrorCode } from '@seduhin/contracts';

import { ApiFailure, NetworkFailure, ResponseMismatch } from './api';

/** Kode yang artinya sama di semua layar. Kode khusus fitur dipetakan di fitur itu. */
const COMMON: Partial<Record<ApiErrorCode, string>> = {
  UNAUTHENTICATED: 'Sesi berakhir. Masukkan PIN lagi.',
  DEVICE_REVOKED: 'Perangkat ini sudah dicabut. Hubungi pemilik.',
  DEVICE_INVALID: 'Token perangkat tidak valid. Pasang ulang perangkat.',
  FORBIDDEN: 'Akun ini tidak punya izin untuk aksi ini.',
  VALIDATION: 'Data yang dikirim tidak valid. Periksa isian lalu coba lagi.',
  BUSINESS_DAY_CLOSED: 'Hari usaha sudah ditutup.',
  NOT_FOUND: 'Data tidak ditemukan di server.',
  OUTLET_NOT_READY:
    'Outlet belum siap dipakai. Hubungi pemilik untuk menyelesaikan pengaturan outlet.',
};

/** Setelan awal outlet belum ada (CORE_POS-004): ditolak pasti, bukan gagal jaringan; jangan diulang/diantrekan. */
export const isOutletNotReady = (e: unknown) =>
  e instanceof ApiFailure && e.error?.code === 'OUTLET_NOT_READY';

/**
 * Pesan galat umum untuk kasir, dipetakan dari `code` (bukan `message` server). Fitur memetakan kode khususnya
 * sendiri lebih dulu lalu jatuh ke sini.
 */
export function commonErrorText(e: unknown): string {
  if (e instanceof NetworkFailure) return 'Server tidak menjawab. Periksa koneksi lalu coba lagi.';
  if (e instanceof ResponseMismatch)
    return 'Versi aplikasi tidak cocok dengan server. Muat ulang aplikasi.';
  if (!(e instanceof ApiFailure)) return 'Terjadi kesalahan. Coba lagi.';
  const known = e.error ? COMMON[e.error.code] : undefined;
  if (known) return known;
  return e.status >= 500
    ? 'Server sedang bermasalah. Tunggu sebentar lalu coba lagi.'
    : 'Permintaan ditolak server. Coba lagi.';
}
