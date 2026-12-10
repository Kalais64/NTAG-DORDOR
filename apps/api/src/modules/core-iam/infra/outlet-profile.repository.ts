import type { OutletStatus, OutletTimezone } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import type { CutoffSchedule } from '../domain/business-date.js';
import { outlet as t } from './schema.js';

/** Isi profil yang bisa diubah Owner (CORE_IAM-009). */
export interface OutletProfileFields {
  name: string;
  npwpd: string | null;
  receiptHeader: string;
  receiptFooter: string;
  timezone: OutletTimezone;
}

/** Baris profil outlet (bentuk domain): jam `HH:MM`, jadwal jam tutup dari 3 kolom. */
export interface OutletProfileRow extends OutletProfileFields {
  status: OutletStatus;
  schedule: CutoffSchedule;
}

const hhmm = (v: string) => v.slice(0, 5);

/** Outlet di tenant `tx` (RLS); `forUpdate` mengunci baris sampai transaksi selesai. */
export async function findOutletProfile(
  tx: Tx,
  outletId: string,
  forUpdate = false,
): Promise<OutletProfileRow | undefined> {
  const q = tx
    .select({
      name: t.name,
      npwpd: t.npwpd,
      receiptHeader: t.receiptHeader,
      receiptFooter: t.receiptFooter,
      timezone: t.timezone,
      status: t.status,
      dayCutoff: t.dayCutoff,
      dayCutoffNext: t.dayCutoffNext,
      dayCutoffNextFrom: t.dayCutoffNextFrom,
    })
    .from(t)
    .where(eq(t.id, outletId));
  const [row] = forUpdate ? await q.for('update') : await q;
  if (!row) return undefined;
  const { dayCutoff, dayCutoffNext, dayCutoffNextFrom, ...rest } = row;
  const next =
    dayCutoffNext !== null && dayCutoffNextFrom !== null
      ? { value: hhmm(dayCutoffNext), from: dayCutoffNextFrom }
      : null;
  return { ...rest, schedule: { dayCutoff: hhmm(dayCutoff), next } };
}

export async function updateOutletProfile(
  tx: Tx,
  outletId: string,
  fields: OutletProfileFields,
  schedule: CutoffSchedule,
): Promise<void> {
  await tx
    .update(t)
    .set({
      ...fields,
      dayCutoff: schedule.dayCutoff,
      dayCutoffNext: schedule.next?.value ?? null,
      dayCutoffNextFrom: schedule.next?.from ?? null,
      updatedAt: new Date(),
    })
    .where(eq(t.id, outletId));
}
