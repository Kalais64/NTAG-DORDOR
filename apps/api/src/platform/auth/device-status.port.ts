import type { TenantContext } from '../tenancy/tenant-context.js';

/** `active` = boleh; `revoked` = dicabut (401 DEVICE_REVOKED); `stale` = `ver` usang/tidak dikenal (401 DEVICE_INVALID). */
export type DeviceStatus = 'active' | 'revoked' | 'stale';

/**
 * Port status perangkat (CORE_IAM-001): didefinisikan di `platform/auth`, diimplementasikan `core-device`
 * (`DeviceStatusAdapter`) dan didaftarkan di `core-device.module.ts`, agar `platform/` tidak mengimpor modul.
 * AuthGuard memanggilnya di setiap request; app gagal start bila port belum terdaftar.
 */
export interface DeviceStatusPort {
  check(ctx: TenantContext, deviceId: string, ver: number): Promise<DeviceStatus>;
}

export const DEVICE_STATUS_PORT = Symbol('DEVICE_STATUS_PORT');
