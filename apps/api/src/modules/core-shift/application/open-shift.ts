import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION, SHIFT_OPENED } from '@seduhin/contracts';
import type { OpenShiftRequest, ShiftOpenedV1 } from '@seduhin/contracts';

import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { outbox } from '../../../platform/outbox/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { businessDateFor } from '../domain/business-date.js';
import {
  defaultOpeningFloat,
  ensureBusinessDay,
  findOpenShiftForShare,
  findShiftById,
  insertShift,
} from '../infra/shift.repository.js';
import type { ShiftRecord } from '../infra/shift.repository.js';

export interface OpenShiftResult {
  /** `true` = shift baru (201); `false` = kirim ulang ID yang sama dari perangkat ini (200, data asli). */
  created: boolean;
  shift: ShiftRecord;
}

/**
 * ID shift tidak dapat dipakai (QA-E1-02): satu kode + pesan generik tanpa `details` untuk semua sebab — dipakai
 * perangkat lain di tenant ini atau oleh baris yang tidak terlihat RLS — agar respons tidak menyebut sebab/lokasinya.
 */
const idUnavailable = () =>
  new ApiException('ID_UNAVAILABLE', 'ID tidak dapat dipakai; buat ID baru lalu kirim ulang');

/**
 * Buka shift online (CORE_SHIFT-001, BR-03-1/3/11, BR-09-1). Satu transaksi `withTenant`: izin `shift.open` →
 * kirim ulang/bentrok → hari usaha (upsert server) → shift → outbox `ShiftOpened` v1. Galat dilempar di dalam
 * transaksi sehingga hari usaha yang baru dibuat ikut batal. Idempotensi = ID shift UUIDv7 dari klien (bukan header
 * `Idempotency-Key`): isian berbeda pada kirim ulang diabaikan, data asli dikembalikan.
 */
@Injectable()
export class OpenShift {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(auth: AuthPrincipal, req: OpenShiftRequest): Promise<OpenShiftResult> {
    const { tenantId, outletId, deviceId, userId } = auth;
    return this.db.withTenant(auth.ctx, async (tx) => {
      if (
        userId === undefined ||
        !(await CoreIam.hasPermission(tx, userId, outletId, PERMISSION.shiftOpen))
      ) {
        throw new ApiException('FORBIDDEN', 'Tidak punya izin membuka shift');
      }
      const prior = await this.replayOrReject(tx, deviceId, req.id);
      if (prior) return { created: false, shift: prior };

      // Setelan shift wajib ada walau klien mengirim kas awal sendiri (CORE_POS-004: 409 OUTLET_NOT_READY).
      const defaultFloat = await defaultOpeningFloat(tx, outletId);
      const openedAt = this.clock.now(); // jam server, tidak pernah dari timestamp UUIDv7
      const oc = await CoreIam.outletClock(tx, outletId);
      const businessDate = businessDateFor(openedAt, oc.timezone, oc.dayCutoff);
      const day = await ensureBusinessDay(tx, tenantId, outletId, businessDate);
      if (day.status === 'closed') {
        throw new ApiException('BUSINESS_DAY_CLOSED', 'Hari usaha sudah ditutup');
      }
      const openingFloat = req.openingFloat ?? defaultFloat;
      const row = {
        id: req.id,
        tenantId,
        outletId,
        deviceId,
        businessDayId: day.id,
        openingFloat,
        openedBy: userId,
        openedAt,
      };
      if (!(await insertShift(tx, row))) {
        // Kalah balapan dengan permintaan paralel: periksa ulang setelah transaksi lain commit.
        const raced = await this.replayOrReject(tx, deviceId, req.id);
        if (raced) return { created: false, shift: raced };
        throw idUnavailable(); // ID dipakai baris yang tidak terlihat RLS
      }
      const shift: ShiftRecord = { ...row, businessDate, openedOffline: false, status: 'open' };
      await outbox.add(tx, {
        ...SHIFT_OPENED,
        payload: {
          shiftId: shift.id,
          outletId,
          deviceId,
          businessDayId: day.id,
          businessDate,
          openingFloat,
          openedBy: userId,
          openedAt: openedAt.toISOString(),
        } satisfies ShiftOpenedV1,
      });
      return { created: true, shift };
    });
  }

  /**
   * ID sama dari perangkat ini → shift asli. ID dipakai perangkat lain → `ID_UNAVAILABLE` (tanpa data).
   * Perangkat sudah punya shift `open` lain → `SHIFT_ALREADY_OPEN {shiftId}`.
   *
   * Dua SELECT = dua snapshot (READ COMMITTED). Permintaan paralel ber-ID sama (ketuk ganda/retry) bisa commit di
   * antara keduanya: baca ID belum melihatnya, baca shift open sudah. Shift open ber-ID sama itu = kirim ulang (200),
   * bukan `SHIFT_ALREADY_OPEN` (CI run 47403434541).
   */
  private async replayOrReject(
    tx: Tx,
    deviceId: string,
    id: string,
  ): Promise<ShiftRecord | undefined> {
    const same = await findShiftById(tx, id);
    if (same) {
      if (same.deviceId === deviceId) return same;
      throw idUnavailable();
    }
    const open = await findOpenShiftForShare(tx, deviceId);
    if (open) {
      if (open.id === id) return open; // perangkat sama (filter kueri)
      throw new ApiException('SHIFT_ALREADY_OPEN', 'Perangkat ini sudah punya shift terbuka', {
        shiftId: open.id,
      });
    }
    return undefined;
  }
}
