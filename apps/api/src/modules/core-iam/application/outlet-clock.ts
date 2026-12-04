import { eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from '../infra/schema.js';

export interface OutletClock {
  timezone: 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';
  /** Jam tutup hari usaha lokal `HH:MM`. */
  dayCutoff: string;
}

/** Outlet tidak ada di tenant konteks `tx` (RLS menyembunyikan outlet tenant lain). */
export class OutletNotFoundError extends Error {
  override readonly name = 'OutletNotFoundError';
  readonly code = 'OUTLET_NOT_FOUND';
  constructor(readonly outletId: string) {
    super(`Outlet ${outletId} tidak ditemukan`);
  }
}

/** `CoreIam.outletClock(tx, outletId)`: zona waktu + jam tutup hari outlet (dipakai CORE_SHIFT-001). */
export async function outletClock(tx: Tx, outletId: string): Promise<OutletClock> {
  const [row] = await tx
    .select({ timezone: outlet.timezone, dayCutoff: outlet.dayCutoff })
    .from(outlet)
    .where(eq(outlet.id, outletId));
  if (!row) throw new OutletNotFoundError(outletId);
  return { timezone: row.timezone, dayCutoff: row.dayCutoff.slice(0, 5) };
}
