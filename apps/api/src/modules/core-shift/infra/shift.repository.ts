import type { Rupiah } from '@seduhin/contracts';
import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { businessDay, outletShiftSettings, shift } from './schema.js';

/** Shift + tanggal hari usahanya (bentuk domain; Rupiah = bigint). */
export interface ShiftRecord {
  id: string;
  outletId: string;
  deviceId: string;
  businessDayId: string;
  businessDate: string;
  openingFloat: Rupiah;
  openedBy: string;
  openedAt: Date;
  openedOffline: boolean;
  status: 'open' | 'closed';
}

/** Outlet belum punya `outlet_shift_settings` (provisioning/seed belum jalan): gagal tertutup → 500, bukan tebakan. */
export class ShiftSettingsNotFoundError extends Error {
  override readonly name = 'ShiftSettingsNotFoundError';
  constructor(readonly outletId: string) {
    super(`outlet_shift_settings untuk outlet ${outletId} tidak ada`);
  }
}

const shiftColumns = {
  id: shift.id,
  outletId: shift.outletId,
  deviceId: shift.deviceId,
  businessDayId: shift.businessDayId,
  businessDate: businessDay.businessDate,
  openingFloat: shift.openingFloat,
  openedBy: shift.openedBy,
  openedAt: shift.openedAt,
  openedOffline: shift.openedOffline,
  status: shift.status,
};

const selectShift = (tx: Tx) =>
  tx
    .select(shiftColumns)
    .from(shift)
    .innerJoin(
      businessDay,
      and(eq(businessDay.tenantId, shift.tenantId), eq(businessDay.id, shift.businessDayId)),
    );

/** Shift ber-ID ini di tenant `tx` (RLS); shift tenant lain tidak terlihat. */
export async function findShiftById(tx: Tx, id: string): Promise<ShiftRecord | undefined> {
  const [row] = await selectShift(tx).where(eq(shift.id, id));
  return row;
}

const openShiftOf = (tx: Tx, deviceId: string) =>
  selectShift(tx).where(
    and(
      eq(shift.deviceId, deviceId),
      eq(shift.status, 'open'),
      sql`not ('shift_overlap' = any(${shift.flags}))`,
    ),
  );

/** Shift `open` perangkat (bukan `shift_overlap`) tanpa kunci: hanya untuk baca (`GET /shifts/current`). */
export async function findOpenShift(tx: Tx, deviceId: string): Promise<ShiftRecord | undefined> {
  const [row] = await openShiftOf(tx, deviceId);
  return row;
}

/**
 * Seperti `findOpenShift`, dengan `FOR SHARE` (baris shift + hari usahanya) untuk facade/use case tulis: tutup
 * shift/hari paralel (UPDATE) menunggu transaksi pemanggil (mis. bayar order CORE_POS-002) selesai, jadi pembayaran
 * tidak masuk shift yang sedang ditutup. Tanpa `OF`: Drizzle menulis nama bertanda schema, sedangkan Postgres hanya
 * menerima nama tanpa schema.
 */
export async function findOpenShiftForShare(
  tx: Tx,
  deviceId: string,
): Promise<ShiftRecord | undefined> {
  const [row] = await openShiftOf(tx, deviceId).for('share');
  return row;
}

export async function defaultOpeningFloat(tx: Tx, outletId: string): Promise<Rupiah> {
  const [row] = await tx
    .select({ v: outletShiftSettings.defaultOpeningFloat })
    .from(outletShiftSettings)
    .where(eq(outletShiftSettings.outletId, outletId));
  if (!row) throw new ShiftSettingsNotFoundError(outletId);
  return row.v;
}

/**
 * Hari usaha (outlet, tanggal): dibuat bila belum ada, aman untuk permintaan bersamaan (unik + `ON CONFLICT DO
 * NOTHING`; READ COMMITTED: insert kedua menunggu yang pertama commit, lalu SELECT melihat barisnya). `FOR SHARE`
 * menahan tutup hari paralel sampai shift baru ter-commit (BR-03-10).
 */
export async function ensureBusinessDay(
  tx: Tx,
  tenantId: string,
  outletId: string,
  date: string,
): Promise<{ id: string; status: 'open' | 'close_pending' | 'closed' }> {
  await tx
    .insert(businessDay)
    .values({ tenantId, outletId, businessDate: date })
    .onConflictDoNothing({
      target: [businessDay.tenantId, businessDay.outletId, businessDay.businessDate],
    });
  const [row] = await tx
    .select({ id: businessDay.id, status: businessDay.status })
    .from(businessDay)
    .where(and(eq(businessDay.outletId, outletId), eq(businessDay.businessDate, date)))
    .for('share');
  if (!row) throw new Error(`business_day ${outletId}/${date} tidak terbaca setelah upsert`);
  return row;
}

/**
 * Insert shift baru; `false` bila bentrok kunci unik mana pun (ID sudah dipakai, termasuk oleh tenant lain yang tak
 * terlihat RLS, atau perangkat sudah punya shift `open`). Pemanggil menentukan sebabnya.
 */
export async function insertShift(
  tx: Tx,
  row: Omit<ShiftRecord, 'businessDate' | 'openedOffline' | 'status'> & { tenantId: string },
): Promise<boolean> {
  const inserted = await tx
    .insert(shift)
    .values({ ...row, openedOffline: false, status: 'open' })
    .onConflictDoNothing()
    .returning({ id: shift.id });
  return inserted.length > 0;
}
