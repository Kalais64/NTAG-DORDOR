// Facade publik core-shift. core-pos (BR-03-13), seed, dan akar komposisi hanya mengimpor dari sini.
import type { Tx } from '../../platform/tenancy/index.js';
import { findOpenShiftForShare } from './infra/shift.repository.js';
import type { ShiftRecord } from './infra/shift.repository.js';

export { CoreShiftModule } from './core-shift.module.js';
export { CORE_SHIFT_DEFAULT_PERMISSIONS } from './domain/default-permissions.js';
export type { ShiftRecord } from './infra/shift.repository.js';

/** Facade sinkron core-shift; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`), tenant dari RLS. */
export const CoreShift = {
  /**
   * Shift `open` perangkat (dengan `businessDayId`/`businessDate`) atau `null`; baris shift dikunci `FOR SHARE`
   * sampai transaksi pemanggil selesai (CORE_POS-002: pembayaran tidak masuk shift yang sedang ditutup).
   */
  async currentShift(tx: Tx, deviceId: string): Promise<ShiftRecord | null> {
    return (await findOpenShiftForShare(tx, deviceId)) ?? null;
  },
} as const;
