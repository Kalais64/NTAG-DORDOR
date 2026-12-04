import { eq, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { device } from '../infra/schema.js';

export interface ReceiptSeq {
  /** Outlet perangkat; pemanggil wajib mencocokkan dengan outlet token. Kode outlet = urusan core-iam. */
  outletId: string;
  deviceCode: string;
  /** Urut nota perangkat setelah dinaikkan (1, 2, …). */
  seq: number;
}

/** Perangkat tidak ada di tenant `tx` (RLS) atau tidak `active`: gagal tertutup (500), tidak ada nomor nota. */
export class DeviceNotUsableError extends Error {
  override readonly name = 'DeviceNotUsableError';
  constructor(readonly deviceId: string) {
    super(`Perangkat ${deviceId} tidak ditemukan atau tidak aktif`);
  }
}

/**
 * `CoreDevice.nextReceiptSeq(tx, deviceId)`: naikkan `device.last_receipt_seq` secara atomik. UPDATE … RETURNING
 * mengunci baris perangkat sampai transaksi pemanggil selesai: order paralel dari perangkat yang sama mendapat urut
 * berbeda, dan rollback (mis. galat sesudahnya) ikut mengembalikan urutnya.
 */
export async function nextReceiptSeq(tx: Tx, deviceId: string): Promise<ReceiptSeq> {
  const [row] = await tx
    .update(device)
    .set({ lastReceiptSeq: sql`${device.lastReceiptSeq} + 1`, updatedAt: sql`now()` })
    .where(eq(device.id, deviceId))
    .returning({
      outletId: device.outletId,
      deviceCode: device.code,
      seq: device.lastReceiptSeq,
      status: device.status,
    });
  if (row?.status !== 'active') throw new DeviceNotUsableError(deviceId);
  return { outletId: row.outletId, deviceCode: row.deviceCode, seq: row.seq };
}
