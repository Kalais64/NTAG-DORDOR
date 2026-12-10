import type { Tx } from '../../../platform/tenancy/index.js';
import { businessDay } from '../domain/business-date.js';
import { findOutletProfile } from '../infra/outlet-profile.repository.js';

export interface OutletClock {
  timezone: 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';
  /** Tanggal usaha lokal `YYYY-MM-DD` instan `at` (BR-09-1). */
  businessDate: string;
  /** Jam tutup hari `HH:MM` yang berlaku untuk `businessDate`. */
  cutoff: string;
}

/** Outlet tidak ada di tenant konteks `tx` (RLS menyembunyikan outlet tenant lain). */
export class OutletNotFoundError extends Error {
  override readonly name = 'OutletNotFoundError';
  readonly code = 'OUTLET_NOT_FOUND';
  constructor(readonly outletId: string) {
    super(`Outlet ${outletId} tidak ditemukan`);
  }
}

/**
 * `CoreIam.outletClock(tx, outletId, at)` (CORE_IAM-009): zona waktu + tanggal usaha + jam tutup yang berlaku untuk
 * instan `at`, dihitung murni dari `day_cutoff`, `day_cutoff_next`, `day_cutoff_next_from` (tidak menulis apa pun).
 */
export async function outletClock(tx: Tx, outletId: string, at: Date): Promise<OutletClock> {
  const row = await findOutletProfile(tx, outletId);
  if (!row) throw new OutletNotFoundError(outletId);
  return { timezone: row.timezone, ...businessDay(at, row.timezone, row.schedule) };
}
