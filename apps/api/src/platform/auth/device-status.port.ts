import type { Tx } from '../tenancy/with-tenant.js';

/** `active` = boleh; `revoked` = dicabut (401 DEVICE_REVOKED); `stale` = `ver` usang/tidak dikenal (401 DEVICE_INVALID). */
export type DeviceStatus = 'active' | 'revoked' | 'stale';

/**
 * Port status perangkat (CORE_IAM-001): didefinisikan di `platform/auth`, diimplementasikan `core-device`
 * (`DeviceStatusAdapter`) dan didaftarkan di `core-device.module.ts`, agar `platform/` tidak mengimpor modul.
 * AuthGuard memanggilnya di setiap request, di dalam transaksi `withTenant` konteks token milik AuthGuard (`tx`),
 * sehingga cek perangkat + cek user (CORE_IAM-003) = satu transaksi. App gagal start bila port belum terdaftar.
 */
export interface DeviceStatusPort {
  check(tx: Tx, deviceId: string, ver: number, outletId: string): Promise<DeviceStatus>;
}

export const DEVICE_STATUS_PORT = Symbol('DEVICE_STATUS_PORT');
