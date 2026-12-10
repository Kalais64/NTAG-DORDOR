import type { OutletShiftSettings } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outletShiftSettings as t } from './schema.js';

/** Baris setelan shift outlet (bentuk domain; Rupiah = bigint). */
export interface ShiftSettingsRow {
  id: string;
  settings: OutletShiftSettings;
}

const columns = {
  id: t.id,
  defaultOpeningFloat: t.defaultOpeningFloat,
  cashVarianceTolerance: t.cashVarianceTolerance,
  cashOutApprovalLimit: t.cashOutApprovalLimit,
  blindClose: t.blindClose,
  dayAutoCloseDelayMinutes: t.dayAutoCloseDelayMinutes,
};

/** Setelan outlet (RLS tenant dari `tx`); `forUpdate` mengunci baris sampai transaksi selesai. */
export async function findShiftSettings(
  tx: Tx,
  outletId: string,
  forUpdate = false,
): Promise<ShiftSettingsRow | undefined> {
  const q = tx.select(columns).from(t).where(eq(t.outletId, outletId));
  const [row] = forUpdate ? await q.for('update') : await q;
  if (!row) return undefined;
  const { id, ...settings } = row;
  return { id, settings };
}

export async function updateShiftSettings(
  tx: Tx,
  id: string,
  settings: OutletShiftSettings,
): Promise<void> {
  await tx
    .update(t)
    .set({ ...settings, updatedAt: new Date() })
    .where(eq(t.id, id));
}
